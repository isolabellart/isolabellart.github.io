import * as nip19 from 'nostr-tools/nip19'
import { isValidHex64, sanitizeRelayUrl } from '../sanitize'
import { isPublicStoryHost } from './stories'
import type { ProfileSearchHit } from './profileSearch'

export interface MentionTrigger {
  startIndex: number
  endIndex: number
  query: string
}

export interface MentionCandidate extends ProfileSearchHit {
  displayName: string
  badge?: 'Following'
}

const MENTION_QUERY_RE = /^[a-zA-Z0-9._-]{0,40}$/
const MENTION_URI_RE = /nostr:(npub1[0-9a-z]+|nprofile1[0-9a-z]+)/gi

function isMentionBoundary(char: string): boolean {
  return /[\s([{<'\",:]/.test(char)
}

export function detectMentionTrigger(text: string, cursorPosition: number): MentionTrigger | null {
  if (!text || cursorPosition <= 0 || cursorPosition > text.length) return null
  const before = text.slice(0, cursorPosition)
  const startIndex = before.lastIndexOf('@')
  if (startIndex < 0) return null
  if (startIndex > 0 && !isMentionBoundary(before[startIndex - 1])) return null
  const query = before.slice(startIndex + 1)
  if (!MENTION_QUERY_RE.test(query)) return null
  return { startIndex, endIndex: cursorPosition, query }
}

function displayName(pubkey: string, profile?: ProfileSearchHit): string {
  const display = profile?.display_name?.trim()
  if (display) return display
  const name = profile?.name?.trim()
  if (name) return name
  try { return nip19.npubEncode(pubkey).slice(0, 14) + '…' }
  catch { return pubkey.slice(0, 10) + '…' }
}

export function rankMentionCandidates(input: {
  query: string
  profiles: Record<string, ProfileSearchHit>
  follows?: readonly string[]
  extraHits?: readonly ProfileSearchHit[]
  excludePubkey?: string
  limit?: number
}): MentionCandidate[] {
  const query = input.query.trim().toLowerCase()
  const follows = [...new Set((input.follows ?? []).map((key) => key.toLowerCase()).filter(isValidHex64))]
  const followSet = new Set(follows)
  const candidates = new Map<string, ProfileSearchHit>()
  for (const pubkey of follows) {
    const profile = input.profiles[pubkey]
    if (profile) candidates.set(pubkey, profile)
  }
  for (const hit of input.extraHits ?? []) {
    const pubkey = hit.pubkey.toLowerCase()
    if (isValidHex64(pubkey) && !candidates.has(pubkey)) candidates.set(pubkey, hit)
  }
  for (const [pubkey, profile] of Object.entries(input.profiles)) {
    const clean = pubkey.toLowerCase()
    if (isValidHex64(clean) && !candidates.has(clean)) candidates.set(clean, profile)
  }

  const ranked: Array<{ result: MentionCandidate; followRank: number; matchRank: number; name: string }> = []
  for (const [pubkey, profile] of candidates) {
    if (pubkey === input.excludePubkey?.toLowerCase()) continue
    const name = (profile.display_name || profile.name || '').trim()
    const haystack = [name, profile.name, profile.display_name, profile.nip05, pubkey].filter(Boolean).join(' ').toLowerCase()
    if (query && !haystack.includes(query)) continue
    if (!query && !name) continue
    const starts = [profile.display_name, profile.name, profile.nip05].some((value) => value?.toLowerCase().startsWith(query))
    ranked.push({
      result: { ...profile, pubkey, displayName: displayName(pubkey, profile), badge: followSet.has(pubkey) ? 'Following' : undefined },
      followRank: followSet.has(pubkey) ? 0 : 1,
      matchRank: starts ? 0 : 1,
      name: name.toLowerCase(),
    })
  }
  ranked.sort((a, b) => a.followRank - b.followRank || a.matchRank - b.matchRank || a.name.localeCompare(b.name))
  return ranked.slice(0, input.limit ?? 8).map((entry) => entry.result)
}

export function applyMentionInsertion(
  text: string, startIndex: number, endIndex: number, pubkey: string, relayHints: readonly string[] = [],
): { text: string; cursorPosition: number; token: string } {
  const cleanPubkey = pubkey.trim().toLowerCase()
  if (!isValidHex64(cleanPubkey)) throw new Error('Invalid mention public key')
  const relays = relayHints
    .map(sanitizeRelayUrl)
    .filter((value): value is string => {
      if (!value) return false
      try {
        const url = new URL(value)
        return url.protocol === 'wss:' && isPublicStoryHost(url.hostname)
      } catch {
        return false
      }
    })
    .slice(0, 2)
  const token = 'nostr:' + nip19.nprofileEncode({ pubkey: cleanPubkey, relays }) + ' '
  const nextText = text.slice(0, startIndex) + token + text.slice(endIndex)
  return { text: nextText, cursorPosition: startIndex + token.length, token }
}

export function extractMentionPubkeysFromContent(content: string, maxMentions = 25): string[] {
  if (!content) return []
  const found: string[] = []
  const seen = new Set<string>()
  MENTION_URI_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = MENTION_URI_RE.exec(content)) !== null) {
    try {
      const decoded = nip19.decode(match[1])
      const pubkey = decoded.type === 'npub' ? decoded.data : decoded.type === 'nprofile' ? decoded.data.pubkey : null
      const clean = pubkey?.toLowerCase()
      if (clean && isValidHex64(clean) && !seen.has(clean)) {
        seen.add(clean)
        found.push(clean)
        if (found.length >= maxMentions) break
      }
    } catch {
      // Ignore malformed bech32 strings and continue scanning.
    }
  }
  return found
}