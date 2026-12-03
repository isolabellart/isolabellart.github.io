import { describe, expect, it } from 'vitest'
import type { Event } from 'nostr-tools/pure'
import { naddrEncode, npubEncode } from 'nostr-tools/nip19'
import {
  NIP29,
  buildChatMessageTemplate,
  canWriteToGroup,
  buildInviteTemplate,
  buildJoinTemplate,
  buildMetadataTemplate,
  buildPutUserTemplate,
  buildRemoveUserTemplate,
  buildSimpleGroupsTags,
  groupKey,
  makeInviteLink,
  parseGroupAdmins,
  parseGroupIdentifier,
  parseGroupMembers,
  parseCurrentGroupMembership,
  parseGroupMetadata,
  parseSimpleGroups,
  randomGroupId,
  randomInviteCode,
} from './nip29'

const pubkey = 'a'.repeat(64)

function event(kind: number, tags: string[][], content = ''): Event {
  return {
    id: 'b'.repeat(64),
    pubkey,
    created_at: 1_700_000_000,
    kind,
    tags,
    content,
    sig: 'c'.repeat(128),
  }
}

describe('NIP-29 group protocol helpers', () => {
  it('parses relay and group identifiers with an optional invite code', () => {
    expect(parseGroupIdentifier("groups.example.com'atelier")).toEqual({
      relayUrl: 'wss://groups.example.com',
      groupId: 'atelier',
    })
    expect(parseGroupIdentifier("wss://groups.example.com'atelier?code=once-123")).toEqual({
      relayUrl: 'wss://groups.example.com',
      groupId: 'atelier',
      inviteCode: 'once-123',
    })
    expect(parseGroupIdentifier("wss://groups.example.com'atelier?invite=once-456")).toEqual({
      relayUrl: 'wss://groups.example.com',
      groupId: 'atelier',
      inviteCode: 'once-456',
    })
    const naddr = naddrEncode({
      identifier: 'atelier',
      pubkey: 'f'.repeat(64),
      kind: NIP29.GROUP_METADATA,
      relays: ['wss://groups.example.com'],
    })
    expect(parseGroupIdentifier(`${naddr}?invite=naddr-invite`)).toEqual({
      relayUrl: 'wss://groups.example.com',
      groupId: 'atelier',
      inviteCode: 'naddr-invite',
    })
    expect(parseGroupIdentifier(`nostr:${naddr}?invite=nostr-invite`)).toEqual({
      relayUrl: 'wss://groups.example.com',
      groupId: 'atelier',
      inviteCode: 'nostr-invite',
    })
    expect(parseGroupIdentifier('not-a-group-link')).toBeNull()
    expect(parseGroupIdentifier("javascript:alert(1)'group")).toBeNull()
  })

  it('normalizes room keys and builds invite links safely', () => {
    expect(groupKey('wss://groups.example.com/', 'atelier')).toBe('wss://groups.example.com|atelier')
    expect(makeInviteLink('wss://groups.example.com/', 'atelier', 'a b')).toBe(
      "wss://groups.example.com'atelier?code=a%20b",
    )
  })

  it('parses NIP-29 metadata and all group flags', () => {
    const metadata = parseGroupMetadata(event(NIP29.GROUP_METADATA, [
      ['d', 'atelier'],
      ['name', 'Atelier'],
      ['picture', 'https://media.example/atelier.png'],
      ['about', 'A shared studio'],
      ['private'],
      ['closed'],
      ['restricted'],
      ['hidden'],
    ]))
    expect(metadata).toEqual({
      groupId: 'atelier',
      name: 'Atelier',
      picture: 'https://media.example/atelier.png',
      about: 'A shared studio',
      isPrivate: true,
      isClosed: true,
      isRestricted: true,
      isHidden: true,
    })
    expect(parseGroupMetadata(event(1, [['d', 'atelier']]))).toBeNull()
  })

  it('parses current administrators with their roles and unique members', () => {
    expect(parseGroupAdmins(event(NIP29.GROUP_ADMINS, [
      ['p', pubkey, 'admin'],
      ['p', 'd'.repeat(64), 'moderator'],
      ['p', pubkey, 'admin'],
    ]))).toEqual([
      { pubkey, roles: ['admin'] },
      { pubkey: 'd'.repeat(64), roles: ['moderator'] },
    ])
    expect(parseGroupMembers(event(NIP29.GROUP_MEMBERS, [
      ['p', pubkey],
      ['p', 'd'.repeat(64)],
      ['p', pubkey],
    ])).sort()).toEqual([pubkey, 'd'.repeat(64)].sort())
  })

  it('resolves membership from the latest kind-9000/9001 event, not kind-39002', () => {
    const memberAdded = {
      ...event(NIP29.PUT_USER, [['h', 'atelier'], ['p', pubkey]]),
      id: '1'.repeat(64),
      created_at: 1_700_000_001,
    }
    const memberRemoved = {
      ...event(NIP29.REMOVE_USER, [['h', 'atelier'], ['p', pubkey]]),
      id: '2'.repeat(64),
      created_at: 1_700_000_002,
    }
    const memberReAdded = {
      ...event(NIP29.PUT_USER, [['h', 'atelier'], ['p', pubkey]]),
      id: '3'.repeat(64),
      created_at: 1_700_000_003,
    }
    const otherGroup = event(NIP29.REMOVE_USER, [['h', 'elsewhere'], ['p', pubkey]])
    const otherUser = event(NIP29.PUT_USER, [['h', 'atelier'], ['p', 'd'.repeat(64)]])

    expect(parseCurrentGroupMembership([], pubkey, 'atelier')).toEqual({
      isMember: false,
      updatedAt: 0,
    })
    expect(parseCurrentGroupMembership([memberAdded], pubkey, 'atelier').isMember).toBe(true)
    expect(parseCurrentGroupMembership([memberAdded, memberRemoved], pubkey, 'atelier').isMember).toBe(false)
    expect(parseCurrentGroupMembership([memberRemoved, memberAdded], pubkey, 'atelier').isMember).toBe(false)
    expect(parseCurrentGroupMembership([memberRemoved, memberReAdded], pubkey, 'atelier').isMember).toBe(true)
    expect(parseCurrentGroupMembership([otherGroup, otherUser], pubkey, 'atelier').isMember).toBe(false)
  })

  it('round-trips the NIP-51 kind-10009 group list tags', () => {
    const entries = [
      { groupId: 'atelier', relayUrl: 'wss://groups.example.com', name: 'Atelier' },
      { groupId: 'garden', relayUrl: 'wss://groups.example.com' },
    ]
    const tags = buildSimpleGroupsTags(entries)
    expect(tags).toEqual([
      ['group', 'atelier', 'wss://groups.example.com', 'Atelier'],
      ['group', 'garden', 'wss://groups.example.com'],
      ['r', 'wss://groups.example.com'],
    ])
    expect(parseSimpleGroups(event(NIP29.GROUP_LIST, tags))).toEqual(entries)
  })

  it('builds group chat messages and reply references in the NIP-29 format', () => {
    const target = { id: 'e'.repeat(64), pubkey: 'd'.repeat(64) }
    const template = buildChatMessageTemplate(
      'atelier',
      'wss://groups.example.com',
      'Hello nostr:' + npubEncode('f'.repeat(64)),
      target,
      ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)],
    )
    expect(template.kind).toBe(NIP29.CHAT_MESSAGE)
    expect(template.tags).toContainEqual(['h', 'atelier', 'wss://groups.example.com'])
    expect(template.tags).toContainEqual(['q', target.id, 'wss://groups.example.com', target.pubkey])
    expect(template.tags).toContainEqual(['p', target.pubkey])
    expect(template.tags).toContainEqual(['p', 'f'.repeat(64)])
    expect(template.tags).toContainEqual(['previous', 'aaaaaaaa', 'bbbbbbbb', 'cccccccc'])
  })

  it('builds group join, metadata and moderator action templates', () => {
    expect(buildJoinTemplate('atelier', 'invite-code').tags).toEqual([
      ['h', 'atelier'],
      ['code', 'invite-code'],
    ])
    expect(buildMetadataTemplate('atelier', {
      name: 'Atelier',
      about: 'Shared studio',
      isPrivate: true,
      isClosed: false,
      isRestricted: true,
      isHidden: false,
    }).tags).toEqual([
      ['h', 'atelier'],
      ['name', 'Atelier'],
      ['about', 'Shared studio'],
      ['private'],
      ['restricted'],
    ])
    expect(buildPutUserTemplate('atelier', 'd'.repeat(64), ['moderator']).tags).toEqual([
      ['h', 'atelier'],
      ['p', 'd'.repeat(64), 'moderator'],
    ])
    expect(buildRemoveUserTemplate('atelier', 'd'.repeat(64)).kind).toBe(NIP29.REMOVE_USER)
    expect(buildInviteTemplate('atelier', 'secret').tags).toContainEqual(['code', 'secret'])
  })

  it('preserves metadata fields not directly edited by the UI', () => {
    const parsed = parseGroupMetadata(event(NIP29.GROUP_METADATA, [
      ['d', 'atelier'],
      ['name', 'Atelier'],
      ['about', 'Old description'],
      ['private'],
      ['banner', 'https://media.example/banner.png'],
      ['supported_kinds', '9', '11'],
      ['parent', 'communities'],
      ['child', 'painting'],
      ['child', 'sculpture'],
    ]))
    expect(parsed?.extraTags).toEqual([
      ['banner', 'https://media.example/banner.png'],
      ['supported_kinds', '9', '11'],
      ['parent', 'communities'],
      ['child', 'painting'],
      ['child', 'sculpture'],
    ])
    expect(buildMetadataTemplate('atelier', {
      ...parsed!,
      name: 'Updated Atelier',
      about: 'Updated description',
    }).tags).toEqual([
      ['h', 'atelier'],
      ['name', 'Updated Atelier'],
      ['about', 'Updated description'],
      ['private'],
      ['banner', 'https://media.example/banner.png'],
      ['supported_kinds', '9', '11'],
      ['parent', 'communities'],
      ['child', 'painting'],
      ['child', 'sculpture'],
    ])
  })

  it('represents disabled NIP-29 metadata flags by omitting their tags', () => {
    expect(buildMetadataTemplate('atelier', {
      isPrivate: false,
      isClosed: false,
      isRestricted: false,
      isHidden: false,
    }).tags).toEqual([['h', 'atelier']])
  })

  it('uses restricted, not private, as the group write gate', () => {
    expect(canWriteToGroup({ isRestricted: false }, true, false, false)).toBe(true)
    expect(canWriteToGroup({ isRestricted: true }, true, false, false)).toBe(false)
    expect(canWriteToGroup({ isRestricted: true }, true, true, false)).toBe(true)
    expect(canWriteToGroup({ isRestricted: true }, true, false, true)).toBe(true)
    expect(canWriteToGroup({ isRestricted: false }, false, false, false)).toBe(false)
  })

  it('generates correctly sized group IDs and invitation codes', () => {
    expect(randomGroupId()).toMatch(/^[a-z0-9]{12}$/)
    expect(randomInviteCode()).toMatch(/^[a-z0-9]{16}$/)
  })
})
