import { verifyEvent, type Event } from 'nostr-tools/pure'
import { nostrPool } from './pool'
import { isValidHex64, sanitizeHttpUrl, sanitizeRelayUrl } from '../sanitize'
import { isPublicStoryHost } from './stories'

export const BACKUP_REPLACEABLE_KINDS = [
  0, 3, 10000, 10001, 10002, 10003, 10004, 10005, 10006, 10007, 10015, 10050, 10063,
  30000, 30001, 30002, 30003, 30015, 30023, 30078, 1418,
] as const

export interface BackupProgress {
  phase: 'querying' | 'publishing' | 'done' | 'cancelled'
  fetched: number
  page?: number
  published: number
  failed: number
  total: number
  message?: string
}

export interface ParsedBackupSummary {
  events: Event[]
  totalLines: number
  validCount: number
  invalidSignatureCount: number
  foreignAuthorCount: number
  malformedLineCount: number
  duplicateCount: number
  kindCounts: Record<number, number>
  mediaUrls: string[]
}

const MEDIA_URL_RE = /https?:\/\/[^\s<>\"'\x60)\]]+/gi
const MEDIA_EXTENSION_RE = /\.(?:jpe?g|png|gif|webp|avif|svg|mp4|mov|m4v|webm|m3u8|mp3|ogg|wav|flac|aac|m4a)(?:[?#].*)?$/i

function verifyEventStrict(event: Event): boolean {
  return verifyEvent({
    id: event.id, pubkey: event.pubkey, created_at: event.created_at, kind: event.kind,
    tags: event.tags, content: event.content, sig: event.sig,
  })
}

function isValidEventShape(value: unknown): value is Event {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.id === 'string' && isValidHex64(candidate.id) &&
    typeof candidate.pubkey === 'string' && isValidHex64(candidate.pubkey) &&
    typeof candidate.created_at === 'number' && Number.isFinite(candidate.created_at) &&
    typeof candidate.kind === 'number' && Number.isInteger(candidate.kind) && candidate.kind >= 0 &&
    Array.isArray(candidate.tags) && candidate.tags.every((tag) =>
      Array.isArray(tag) && tag.every((part) => typeof part === 'string')) &&
    typeof candidate.content === 'string' && typeof candidate.sig === 'string' &&
    candidate.sig.length === 128 && /^[0-9a-f]{128}$/i.test(candidate.sig)
}

function cleanMediaUrl(raw: string): string | null {
  const value = raw.replace(/[.,;:!?)]+$/, '')
  const safe = sanitizeHttpUrl(value)
  if (!safe) return null
  try {
    const url = new URL(safe)
    return url.protocol === 'https:' && isPublicStoryHost(url.hostname) ? safe : null
  } catch {
    return null
  }
}

export function extractMediaUrlsFromEvents(events: readonly Event[]): string[] {
  const urls = new Set<string>()
  for (const event of events) {
    for (const tag of event.tags) {
      if (!Array.isArray(tag) || tag.length < 2) continue
      if (tag[0] === 'imeta') {
        for (const part of tag.slice(1)) {
          if (part.startsWith('url ')) {
            const safe = cleanMediaUrl(part.slice(4).trim())
            if (safe) urls.add(safe)
          }
        }
      } else if (['image', 'thumb', 'url', 'media'].includes(tag[0]) || tag[0] === 'r') {
        const safe = cleanMediaUrl(tag[1])
        if (safe && (tag[0] !== 'r' || MEDIA_EXTENSION_RE.test(safe))) urls.add(safe)
      }
    }
    const matches = event.content.match(MEDIA_URL_RE) ?? []
    for (const match of matches) {
      const safe = cleanMediaUrl(match)
      if (safe && MEDIA_EXTENSION_RE.test(safe)) urls.add(safe)
    }
  }
  return [...urls]
}

export function serializeEventsToJsonl(events: readonly Event[]): string {
  const unique = new Map<string, Event>()
  for (const event of events) {
    if (event && isValidHex64(event.id) && verifyEventStrict(event) && !unique.has(event.id)) {
      unique.set(event.id, event)
    }
  }
  const sorted = [...unique.values()].sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
  return sorted.length ? sorted.map((event) => JSON.stringify(event)).join('\n') + '\n' : ''
}

/** Parse line-delimited events and exclude malformed, foreign, duplicate or invalidly signed data. */
export function parseJsonlBackup(rawText: string, expectedPubkey?: string): ParsedBackupSummary {
  const expected = expectedPubkey?.toLowerCase()
  const events: Event[] = []
  const seen = new Set<string>()
  const kindCounts: Record<number, number> = {}
  let totalLines = 0, invalidSignatureCount = 0, foreignAuthorCount = 0, malformedLineCount = 0, duplicateCount = 0

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    totalLines++
    let value: unknown
    try { value = JSON.parse(line) } catch { malformedLineCount++; continue }
    if (!isValidEventShape(value)) { malformedLineCount++; continue }
    const event: Event = {
      ...value, id: value.id.toLowerCase(), pubkey: value.pubkey.toLowerCase(), sig: value.sig.toLowerCase(),
      tags: value.tags.map((tag) => [...tag]),
    }
    if (!verifyEventStrict(event)) { invalidSignatureCount++; continue }
    if (expected && event.pubkey !== expected) { foreignAuthorCount++; continue }
    if (seen.has(event.id)) { duplicateCount++; continue }
    seen.add(event.id)
    events.push(event)
    kindCounts[event.kind] = (kindCounts[event.kind] ?? 0) + 1
  }
  events.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
  return {
    events, totalLines, validCount: events.length, invalidSignatureCount, foreignAuthorCount,
    malformedLineCount, duplicateCount, kindCounts, mediaUrls: extractMediaUrlsFromEvents(events),
  }
}

function cleanRelays(relays: readonly string[]): string[] {
  return [...new Set(relays.map(sanitizeRelayUrl).filter((value): value is string => Boolean(value)))].slice(0, 30)
}

export async function fetchUserBackupEvents(
  pubkey: string, relays: readonly string[], options?: {
    maxPages?: number; pageLimit?: number; signal?: AbortSignal; onProgress?: (progress: BackupProgress) => void
  },
): Promise<Event[]> {
  if (!isValidHex64(pubkey)) throw new Error('Invalid Nostr public key')
  const author = pubkey.toLowerCase()
  const targets = cleanRelays(relays)
  if (!targets.length) throw new Error('No valid read relays configured')
  const maxPages = Math.max(1, Math.min(40, options?.maxPages ?? 20))
  const pageLimit = Math.max(50, Math.min(500, options?.pageLimit ?? 500))
  const collected = new Map<string, Event>()
  const record = (batch: Event[]) => {
    for (const event of batch) {
      if (event.pubkey.toLowerCase() === author && !collected.has(event.id) && verifyEventStrict(event)) collected.set(event.id, event)
    }
  }
  const signal = options?.signal
  if (signal?.aborted) return []
  options?.onProgress?.({ phase: 'querying', fetched: 0, page: 0, published: 0, failed: 0, total: 0, message: 'Fetching profile, lists and recent events…' })
  const replaceables = await nostrPool.query(targets, { authors: [author], kinds: [...BACKUP_REPLACEABLE_KINDS], limit: 250 }, 7000)
  record(replaceables)

  let until: number | undefined
  for (let page = 1; page <= maxPages; page++) {
    if (signal?.aborted) {
      options?.onProgress?.({ phase: 'cancelled', fetched: collected.size, page, published: 0, failed: 0, total: collected.size, message: 'Backup scan cancelled' })
      break
    }
    options?.onProgress?.({ phase: 'querying', fetched: collected.size, page, published: 0, failed: 0, total: 0, message: 'Scanning event history, page ' + page + '…' })
    const filter = { authors: [author], limit: pageLimit, ...(until === undefined ? {} : { until }) }
    const batch = await nostrPool.query(targets, filter, 7000)
    const before = collected.size
    record(batch)
    if (!batch.length || collected.size === before) break
    const oldest = Math.min(...batch.map((event) => event.created_at))
    if (!Number.isFinite(oldest) || (until !== undefined && oldest >= until)) break
    until = oldest - 1
    if (batch.length < pageLimit) break
  }
  const events = [...collected.values()].sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
  if (!signal?.aborted) options?.onProgress?.({ phase: 'done', fetched: events.length, published: 0, failed: 0, total: events.length, message: 'Collected ' + events.length + ' verified events' })
  return events
}

export async function broadcastBackupEvents(
  events: readonly Event[], relays: readonly string[], options?: {
    expectedPubkey?: string; batchSize?: number; pauseMs?: number; signal?: AbortSignal;
    onProgress?: (progress: BackupProgress) => void
  },
): Promise<{ published: number; failed: number; cancelled: boolean; errors: string[] }> {
  const targets = cleanRelays(relays)
  if (!targets.length) throw new Error('No valid write relays configured')
  const expected = options?.expectedPubkey?.toLowerCase()
  const verified = events.filter((event) => verifyEventStrict(event) && (!expected || event.pubkey.toLowerCase() === expected))
  const batchSize = Math.max(1, Math.min(20, options?.batchSize ?? 5))
  const pauseMs = Math.max(0, Math.min(2000, options?.pauseMs ?? 120))
  const errors = new Set<string>()
  let published = 0, failed = 0
  for (let index = 0; index < verified.length; index += batchSize) {
    if (options?.signal?.aborted) {
      options?.onProgress?.({ phase: 'cancelled', fetched: verified.length, published, failed, total: verified.length, message: 'Restore cancelled' })
      return { published, failed, cancelled: true, errors: [...errors] }
    }
    const batch = verified.slice(index, index + batchSize)
    const results = await Promise.all(batch.map((event) => nostrPool.publish(targets, event).catch((error) => {
      return [{ relay: targets[0], ok: false, reason: error instanceof Error ? error.message : 'Publish failed' }]
    })))
    for (const relayResults of results) {
      if (relayResults.some((result) => result.ok)) published++
      else {
        failed++
        for (const result of relayResults) if (result.reason && errors.size < 8) errors.add(result.relay + ': ' + result.reason)
      }
    }
    options?.onProgress?.({ phase: 'publishing', fetched: verified.length, published, failed, total: verified.length, message: 'Restoring ' + published + ' of ' + verified.length + ' events…' })
    if (pauseMs > 0 && index + batchSize < verified.length) await new Promise((resolve) => setTimeout(resolve, pauseMs))
  }
  options?.onProgress?.({ phase: 'done', fetched: verified.length, published, failed, total: verified.length, message: 'Restore finished' })
  return { published, failed, cancelled: false, errors: [...errors] }
}