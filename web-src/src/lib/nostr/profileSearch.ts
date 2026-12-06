import * as nip19 from 'nostr-tools/nip19'
import { isValidHex64, sanitizePublicHttpsUrl } from '../sanitize'
import { useNostrStore } from '../store/useNostrStore'
import { nostrPool } from './pool'

export interface ProfileSearchHit {
  pubkey: string
  name?: string
  display_name?: string
  picture?: string
  nip05?: string
  about?: string
}

export function resolveDirectPubkey(raw: string): string | null {
  const clean = raw.trim()
  if (isValidHex64(clean)) return clean.toLowerCase()
  if (/^(?:npub1|nprofile1)/i.test(clean)) {
    try {
      const decoded = nip19.decode(clean)
      if (decoded.type === 'npub' && isValidHex64(decoded.data)) return decoded.data.toLowerCase()
      if (decoded.type === 'nprofile' && isValidHex64(decoded.data.pubkey)) return decoded.data.pubkey.toLowerCase()
    } catch {
      return null
    }
  }
  return null
}

export async function resolveNip05Pubkey(
  handle: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const parts = handle.trim().split('@')
  if (parts.length !== 2) return null
  const [rawName, rawDomain] = parts
  const name = rawName || '_'
  if (!/^[a-z0-9._-]{1,64}$/i.test(name) || !rawDomain || rawDomain.length > 253) return null
  const safe = sanitizePublicHttpsUrl('https://' + rawDomain + '/.well-known/nostr.json?name=' + encodeURIComponent(name))
  if (!safe) return null
  let url: URL
  try {
    url = new URL(safe)
  } catch {
    return null
  }
  if (url.username || url.password || url.port || url.hostname.toLowerCase() !== rawDomain.toLowerCase()) return null

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timeout = controller ? setTimeout(() => controller.abort(), 4000) : null
  try {
    const response = await fetchImpl(safe, {
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller?.signal,
    })
    if (!response.ok) return null
    const data = await response.json() as { names?: Record<string, unknown> }
    const key = data.names?.[name] ?? data.names?.[name.toLowerCase()]
    return typeof key === 'string' && isValidHex64(key) ? key.toLowerCase() : null
  } catch {
    return null
  } finally {
    if (timeout !== null) clearTimeout(timeout)
  }
}

function toHit(pubkey: string, profile?: {
  name?: string; display_name?: string; picture?: string; nip05?: string; about?: string
}): ProfileSearchHit {
  return {
    pubkey: pubkey.toLowerCase(),
    name: profile?.name,
    display_name: profile?.display_name,
    picture: profile?.picture,
    nip05: profile?.nip05,
    about: profile?.about,
  }
}

export async function searchProfiles(rawQuery: string, relays: string[]): Promise<ProfileSearchHit[]> {
  const query = rawQuery.trim()
  if (!query) return []
  const nostr = useNostrStore.getState()
  const hits = new Map<string, ProfileSearchHit>()
  const add = (pubkey: string) => {
    const clean = pubkey.toLowerCase()
    if (!isValidHex64(clean) || hits.has(clean)) return
    hits.set(clean, toHit(clean, useNostrStore.getState().profiles[clean]))
  }

  const direct = resolveDirectPubkey(query)
  if (direct) {
    if (!useNostrStore.getState().profiles[direct]) await nostr.fetchProfiles([direct])
    add(direct)
    return [...hits.values()]
  }

  if (query.includes('@') && !/\s/.test(query)) {
    const resolved = await resolveNip05Pubkey(query)
    if (resolved) {
      if (!useNostrStore.getState().profiles[resolved]) await nostr.fetchProfiles([resolved])
      add(resolved)
    }
  }

  const needle = query.toLowerCase()
  const localProfiles = useNostrStore.getState().profiles
  const localEntries = Object.entries(localProfiles).map(([pubkey, profile]) => ({
    pubkey, profile,
    score: [profile.display_name, profile.name, profile.nip05, pubkey].some((value) =>
      value?.toLowerCase().startsWith(needle)) ? 0 : 1,
  })).filter((entry) => [entry.profile.display_name, entry.profile.name, entry.profile.nip05, entry.pubkey]
    .some((value) => value?.toLowerCase().includes(needle)))
    .sort((a, b) => a.score - b.score ||
      (b.profile.updatedAt || 0) - (a.profile.updatedAt || 0))
  for (const entry of localEntries.slice(0, 20)) add(entry.pubkey)

  if (query.length >= 2 && relays.length > 0) {
    try {
      const events = await nostrPool.query(relays, { kinds: [0], search: query, limit: 20 }, 3500)
      for (const event of events) nostr.ingestEvent(event)
      for (const event of events) add(event.pubkey)
    } catch {
      // Optional NIP-50 support: local cached matches remain available.
    }
  }

  const follows = new Set(nostr.follows)
  return [...hits.values()].sort((a, b) => {
    const aFollowed = follows.has(a.pubkey) ? 0 : 1
    const bFollowed = follows.has(b.pubkey) ? 0 : 1
    const aName = (a.display_name || a.name || '').toLowerCase().startsWith(needle) ? 0 : 1
    const bName = (b.display_name || b.name || '').toLowerCase().startsWith(needle) ? 0 : 1
    return aFollowed - bFollowed || aName - bName
  }).slice(0, 25)
}