import type { Event, EventTemplate } from 'nostr-tools/pure'
import * as nip19 from 'nostr-tools/nip19'
import { sanitizeRelayUrl } from '../sanitize'

export const NIP29 = {
  CHAT_MESSAGE: 9,
  PUT_USER: 9000,
  REMOVE_USER: 9001,
  EDIT_METADATA: 9002,
  CREATE_GROUP: 9007,
  DELETE_GROUP: 9008,
  CREATE_INVITE: 9009,
  JOIN_REQUEST: 9021,
  LEAVE_REQUEST: 9022,
  GROUP_METADATA: 39000,
  GROUP_ADMINS: 39001,
  GROUP_MEMBERS: 39002,
  GROUP_LIST: 10009,
} as const

export const DEFAULT_COMMUNITY_RELAY = 'wss://groups.hzrd149.com'
export const DEFAULT_COMMUNITY_GROUP_ID = '2f28ff'
export const DEFAULT_COMMUNITY_IDENTIFIER = `${DEFAULT_COMMUNITY_RELAY}'${DEFAULT_COMMUNITY_GROUP_ID}`

export interface GroupMetadata {
  groupId: string
  name: string | null
  picture: string | null
  about: string | null
  isPrivate: boolean
  isClosed: boolean
  isRestricted: boolean
  isHidden: boolean
  /** Metadata tags unknown to this UI, preserved during complete kind:9002 edits. */
  extraTags?: string[][]
}

export interface GroupAdmin {
  pubkey: string
  roles: string[]
}

export interface GroupListEntry {
  groupId: string
  relayUrl: string
  name?: string
}

export interface ParsedGroupIdentifier {
  relayUrl: string
  groupId: string
  inviteCode?: string
}

export function groupKey(relayUrl: string, groupId: string): string {
  return `${relayUrl.replace(/\/$/, '')}|${groupId}`
}

export function parseGroupIdentifier(input: string): ParsedGroupIdentifier | null {
  const clean = input.trim().replace(/^nostr:(?=naddr1)/i, '')
  const questionMark = clean.indexOf('?')
  const identifier = questionMark >= 0 ? clean.slice(0, questionMark) : clean
  const parameters = new URLSearchParams(questionMark >= 0 ? clean.slice(questionMark + 1) : '')
  const inviteCode = parameters.get('invite')?.trim() || parameters.get('code')?.trim() || undefined

  // NIP-29 group references may use an naddr to kind:39000 metadata.
  if (/^naddr1/i.test(identifier)) {
    try {
      const decoded = nip19.decode(identifier)
      if (decoded.type !== 'naddr' || decoded.data.kind !== NIP29.GROUP_METADATA) return null
      const groupId = decoded.data.identifier.trim()
      if (!groupId || !/^[a-zA-Z0-9._-]{1,128}$/.test(groupId)) return null
      const relayUrl = (decoded.data.relays ?? [])
        .map((hint) => sanitizeRelayUrl(hint))
        .find((hint): hint is string => Boolean(hint))
      if (!relayUrl) return null
      return { relayUrl, groupId, ...(inviteCode ? { inviteCode } : {}) }
    } catch {
      return null
    }
  }

  const apostrophe = identifier.indexOf("'")
  if (apostrophe < 1) return null
  const relayPart = identifier.slice(0, apostrophe).trim().replace(/^\/+/, '')
  const groupId = identifier.slice(apostrophe + 1).trim()
  if (!groupId || !/^[a-zA-Z0-9._-]{1,128}$/.test(groupId)) return null

  const candidate = /^(wss?:\/\/)/i.test(relayPart) ? relayPart : `wss://${relayPart}`
  const relayUrl = sanitizeRelayUrl(candidate)
  if (!relayUrl) return null
  return { relayUrl, groupId, ...(inviteCode ? { inviteCode } : {}) }
}

export function parseGroupMetadata(event: Event): GroupMetadata | null {
  if (event.kind !== NIP29.GROUP_METADATA) return null
  const groupId = event.tags.find((tag) => tag[0] === 'd' && tag[1])?.[1]
  if (!groupId) return null
  const value = (tagName: string) => event.tags.find((tag) => tag[0] === tagName && tag[1])?.[1] ?? null
  const has = (tagName: string) => event.tags.some((tag) => tag[0] === tagName)
  return {
    groupId,
    name: value('name'),
    picture: value('picture'),
    about: value('about'),
    isPrivate: has('private'),
    isClosed: has('closed'),
    isRestricted: has('restricted'),
    isHidden: has('hidden'),
    ...(() => {
      const knownTags = new Set(['d', 'name', 'picture', 'about', 'private', 'closed', 'restricted', 'hidden'])
      const extraTags = event.tags.filter((tag) => tag[0] && !knownTags.has(tag[0])).map((tag) => [...tag])
      return extraTags.length > 0 ? { extraTags } : {}
    })(),
  }
}

export function parseGroupAdmins(event: Event): GroupAdmin[] {
  if (event.kind !== NIP29.GROUP_ADMINS) return []
  const seen = new Set<string>()
  return event.tags
    .filter((tag) => tag[0] === 'p' && !!tag[1] && /^[0-9a-f]{64}$/i.test(tag[1]))
    .map((tag) => ({ pubkey: tag[1].toLowerCase(), roles: tag.slice(2).filter(Boolean) }))
    .filter((entry) => {
      if (seen.has(entry.pubkey)) return false
      seen.add(entry.pubkey)
      return true
    })
}

/**
 * Resolve a user's current membership from the latest NIP-29 moderation event.
 * kind:39002 is optional and may be partial, so it is not authoritative here.
 * Per NIP-29, no matching kind:9000/9001 event means the user is not a member.
 */
export function parseCurrentGroupMembership(
  events: Event[],
  pubkey: string,
  groupId: string,
): { isMember: boolean; updatedAt: number } {
  const target = pubkey.toLowerCase()
  const latest = events
    .filter((event) =>
      (event.kind === NIP29.PUT_USER || event.kind === NIP29.REMOVE_USER) &&
      event.tags.some((tag) => tag[0] === 'h' && tag[1] === groupId) &&
      event.tags.some((tag) => tag[0] === 'p' && tag[1]?.toLowerCase() === target),
    )
    .sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id))[0]

  return {
    isMember: latest?.kind === NIP29.PUT_USER,
    updatedAt: latest?.created_at ?? 0,
  }
}

export function parseGroupMembers(event: Event): string[] {
  if (event.kind !== NIP29.GROUP_MEMBERS) return []
  return [...new Set(event.tags
    .filter((tag) => tag[0] === 'p' && !!tag[1] && /^[0-9a-f]{64}$/i.test(tag[1]))
    .map((tag) => tag[1].toLowerCase()))]
}

export function parseSimpleGroups(event: Event): GroupListEntry[] {
  if (event.kind !== NIP29.GROUP_LIST) return []
  const result: GroupListEntry[] = []
  const seen = new Set<string>()
  for (const tag of event.tags) {
    if (tag[0] !== 'group' || !tag[1] || !tag[2]) continue
    const relayUrl = sanitizeRelayUrl(tag[2])
    if (!relayUrl) continue
    const key = groupKey(relayUrl, tag[1])
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ groupId: tag[1], relayUrl, ...(tag[3] ? { name: tag[3] } : {}) })
  }
  return result
}

export function buildSimpleGroupsTags(groups: GroupListEntry[]): string[][] {
  const unique = new Map<string, GroupListEntry>()
  for (const entry of groups) {
    const relayUrl = sanitizeRelayUrl(entry.relayUrl)
    if (!relayUrl || !entry.groupId.trim()) continue
    const normalized = { ...entry, relayUrl, groupId: entry.groupId.trim() }
    unique.set(groupKey(relayUrl, normalized.groupId), normalized)
  }
  const entries = [...unique.values()]
  const tags = entries.map((entry) => entry.name
    ? ['group', entry.groupId, entry.relayUrl, entry.name]
    : ['group', entry.groupId, entry.relayUrl])
  for (const relayUrl of new Set(entries.map((entry) => entry.relayUrl))) {
    tags.push(['r', relayUrl])
  }
  return tags
}

export function buildChatMessageTemplate(
  groupId: string,
  relayUrl: string,
  content: string,
  replyTo?: Pick<Event, 'id' | 'pubkey'>,
  previousEventIds: string[] = [],
): EventTemplate {
  const tags: string[][] = [['h', groupId, relayUrl]]
  if (replyTo) {
    tags.push(['q', replyTo.id, relayUrl, replyTo.pubkey])
    tags.push(['p', replyTo.pubkey])
  }
  const previous = [...new Set(previousEventIds
    .filter((id) => /^[0-9a-f]{64}$/i.test(id))
    .map((id) => id.slice(0, 8).toLowerCase()))]
  if (previous.length > 0) tags.push(['previous', ...previous])
  const mentionPattern = /nostr:(npub1[a-z0-9]+|nprofile1[a-z0-9]+)/gi
  for (const match of content.matchAll(mentionPattern)) {
    try {
      const decoded = nip19.decode(match[1])
      const pubkey = decoded.type === 'npub'
        ? decoded.data
        : decoded.type === 'nprofile'
          ? decoded.data.pubkey
          : null
      if (pubkey && !tags.some((tag) => tag[0] === 'p' && tag[1] === pubkey)) {
        tags.push(['p', pubkey])
      }
    } catch {
      // Ignore malformed textual mentions. The message itself remains publishable.
    }
  }
  return { kind: NIP29.CHAT_MESSAGE, created_at: Math.floor(Date.now() / 1000), tags, content }
}

export function buildGroupTemplate(
  kind: number,
  groupId: string,
  tags: string[][] = [],
  content = '',
): EventTemplate {
  return {
    kind,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['h', groupId], ...tags],
    content,
  }
}

/**
 * NIP-29 separates read privacy (private) from write permissions (restricted).
 * The client still needs an authenticated identity; the relay remains authoritative.
 */
export function canWriteToGroup(
  metadata: Pick<GroupMetadata, 'isRestricted'> | null,
  hasIdentity: boolean,
  isMember: boolean,
  isAdmin: boolean,
): boolean {
  return Boolean(hasIdentity && (!metadata?.isRestricted || isMember || isAdmin))
}

export function buildMetadataTemplate(
  groupId: string,
  metadata: Partial<Omit<GroupMetadata, 'groupId'>>,
): EventTemplate {
  const tags: string[][] = []
  if (metadata.name !== undefined && metadata.name !== null) tags.push(['name', metadata.name])
  if (metadata.about !== undefined && metadata.about !== null) tags.push(['about', metadata.about])
  if (metadata.picture !== undefined && metadata.picture) tags.push(['picture', metadata.picture])
  // NIP-29 flags are presence-based: an absent tag represents false.
  if (metadata.isPrivate) tags.push(['private'])
  if (metadata.isClosed) tags.push(['closed'])
  if (metadata.isRestricted) tags.push(['restricted'])
  if (metadata.isHidden) tags.push(['hidden'])
  const reservedTags = new Set(['h', 'd', 'name', 'picture', 'about', 'private', 'closed', 'restricted', 'hidden'])
  for (const extraTag of metadata.extraTags ?? []) {
    if (extraTag.length > 0 && !reservedTags.has(extraTag[0])) tags.push([...extraTag])
  }
  return buildGroupTemplate(NIP29.EDIT_METADATA, groupId, tags)
}

export function buildPutUserTemplate(groupId: string, pubkey: string, roles: string[] = []): EventTemplate {
  return buildGroupTemplate(NIP29.PUT_USER, groupId, [['p', pubkey, ...roles.filter(Boolean)]])
}

export function buildRemoveUserTemplate(groupId: string, pubkey: string): EventTemplate {
  return buildGroupTemplate(NIP29.REMOVE_USER, groupId, [['p', pubkey]])
}

export function buildInviteTemplate(groupId: string, code: string): EventTemplate {
  return buildGroupTemplate(NIP29.CREATE_INVITE, groupId, [['code', code]])
}

export function buildJoinTemplate(groupId: string, inviteCode?: string): EventTemplate {
  return buildGroupTemplate(NIP29.JOIN_REQUEST, groupId, inviteCode ? [['code', inviteCode]] : [])
}

export function randomGroupId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('')
}

export function randomInviteCode(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('')
}

export function makeInviteLink(relayUrl: string, groupId: string, code?: string): string {
  const base = `${relayUrl.replace(/\/$/, '')}'${groupId}`
  return code ? `${base}?code=${encodeURIComponent(code)}` : base
}
