import { create } from 'zustand'
import type { Event, EventTemplate } from 'nostr-tools/pure'
import type { SubCloser } from 'nostr-tools/pool'
import { nostrPool } from '../nostr/pool'
import { loadCachedGroupMessages, saveCachedGroupMessage } from '../storage/groupMessageCache'
import { sanitizeRelayUrl } from '../sanitize'
import { useAuthStore } from './useAuthStore'
import { useSettingsStore } from './useSettingsStore'
import { useNostrStore } from './useNostrStore'
import {
  NIP29,
  DEFAULT_COMMUNITY_RELAY,
  DEFAULT_COMMUNITY_GROUP_ID,
  groupKey,
  parseGroupMetadata,
  parseGroupAdmins,
  parseGroupMembers,
  parseCurrentGroupMembership,
  parseSimpleGroups,
  buildSimpleGroupsTags,
  buildGroupTemplate,
  buildChatMessageTemplate,
  buildMetadataTemplate,
  buildPutUserTemplate,
  buildRemoveUserTemplate,
  buildInviteTemplate,
  buildJoinTemplate,
  randomGroupId,
  randomInviteCode,
  type GroupMetadata,
  type GroupAdmin,
  type GroupListEntry,
} from '../nostr/nip29'

export interface GroupMessage {
  id: string
  senderPubkey: string
  content: string
  createdAt: number
  replyToId?: string
}

export interface GroupRoom {
  relayUrl: string
  groupId: string
  metadata: GroupMetadata | null
  admins: GroupAdmin[]
  members: string[]
  currentUserMembership: boolean | null
  membershipUpdatedAt: number
  messages: GroupMessage[]
  unreadCount: number
  lastSeenId: string | null
  lastSeenAt: number
  loading: boolean
  error: string | null
  lastMessageAt: number
}

export interface DiscoveredGroup {
  relayUrl: string
  metadata: GroupMetadata
  members: string[]
}

interface PersistedGroup {
  relayUrl: string
  groupId: string
  metadata: GroupMetadata | null
  admins: GroupAdmin[]
  members: string[]
  lastSeenId: string | null
  lastSeenAt: number
}

const MAX_MESSAGES_PER_GROUP = 120
const subscriptions = new Map<string, SubCloser[]>()
const seenEvents = new Set<string>()
let ownerPubkey: string | null = null
let loadGeneration = 0

function storageKey(pubkey: string): string {
  return `postilla_web_groups_v1_${pubkey.toLowerCase()}`
}

function readPersisted(pubkey: string): PersistedGroup[] {
  try {
    const raw = localStorage.getItem(storageKey(pubkey))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is PersistedGroup =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as PersistedGroup).relayUrl === 'string' &&
      typeof (item as PersistedGroup).groupId === 'string',
    )
  } catch {
    return []
  }
}

function persistRooms(rooms: Record<string, GroupRoom>) {
  if (!ownerPubkey) return
  const snapshot: PersistedGroup[] = Object.values(rooms).map((room) => ({
    relayUrl: room.relayUrl,
    groupId: room.groupId,
    metadata: room.metadata,
    admins: room.admins,
    members: room.members,
    lastSeenId: room.lastSeenId,
    lastSeenAt: room.lastSeenAt,
  }))
  try {
    localStorage.setItem(storageKey(ownerPubkey), JSON.stringify(snapshot))
  } catch {
    // Relay history can be reloaded; keep the in-memory session usable on quota errors.
  }
}

function makeRoom(relayUrl: string, groupId: string, persisted?: Partial<PersistedGroup>): GroupRoom {
  return {
    relayUrl,
    groupId,
    metadata: persisted?.metadata ?? null,
    admins: persisted?.admins ?? [],
    members: persisted?.members ?? [],
    currentUserMembership: null,
    membershipUpdatedAt: 0,
    messages: [],
    unreadCount: 0,
    lastSeenId: persisted?.lastSeenId ?? null,
    lastSeenAt: persisted?.lastSeenAt ?? 0,
    loading: true,
    error: null,
    lastMessageAt: 0,
  }
}

function eventGroupId(event: Event): string | null {
  return event.tags.find((tag) => tag[0] === 'h' && !!tag[1])?.[1] ?? null
}

function replyId(event: Event): string | undefined {
  return event.tags.find((tag) => tag[0] === 'q' && !!tag[1])?.[1]
    ?? event.tags.find((tag) => tag[0] === 'e' && !!tag[1] && tag[3] === 'reply')?.[1]
}

function asMessage(event: Event): GroupMessage {
  return {
    id: event.id,
    senderPubkey: event.pubkey,
    content: event.content,
    createdAt: event.created_at,
    replyToId: replyId(event),
  }
}

function hasPublishOk(results: { ok: boolean; reason?: string }[]): boolean {
  return results.some((result) =>
    result.ok || /duplicate|already exists/i.test(result.reason ?? ''),
  )
}

async function signAndPublish(relayUrl: string, template: EventTemplate): Promise<Event> {
  const signer = useAuthStore.getState().signer
  if (!signer?.canSign) throw new Error('Sign in with a Nostr signer to perform this action.')
  const event = await signer.signEvent(template)
  const results = await nostrPool.publish([relayUrl], event)
  if (!hasPublishOk(results)) {
    const reason = results.find((result) => result.reason)?.reason
    throw new Error(reason || `The group relay did not confirm event kind ${event.kind}.`)
  }
  return event
}

async function publishGroupList(rooms: Record<string, GroupRoom>): Promise<void> {
  const signer = useAuthStore.getState().signer
  if (!signer?.canSign) return
  const entries: GroupListEntry[] = Object.values(rooms).map((room) => ({
    groupId: room.groupId,
    relayUrl: room.relayUrl,
    name: room.metadata?.name ?? undefined,
  }))
  const event = await signer.signEvent({
    kind: NIP29.GROUP_LIST,
    created_at: Math.floor(Date.now() / 1000),
    tags: buildSimpleGroupsTags(entries),
    content: '',
  })
  const relays = useSettingsStore.getState().getWriteRelays()
  if (relays.length > 0) {
    await nostrPool.publish(relays, event)
  }
}

export interface GroupState {
  rooms: Record<string, GroupRoom>
  discoveredGroups: DiscoveredGroup[]
  discoveryLoading: boolean
  activeGroupKey: string | null
  loadingGroups: boolean
  error: string | null

  loadJoinedGroups: (pubkey: string) => Promise<void>
  reset: () => void
  subscribeGroup: (relayUrl: string, groupId: string) => void
  unsubscribeGroup: (relayUrl: string, groupId: string) => void
  addGroup: (relayUrl: string, groupId: string, name?: string) => Promise<void>
  joinGroup: (relayUrl: string, groupId: string, inviteCode?: string) => Promise<void>
  createGroup: (relayUrl: string, params: {
    name: string
    about?: string
    picture?: string
    isPrivate?: boolean
    isClosed?: boolean
    isRestricted?: boolean
    isHidden?: boolean
  }) => Promise<string>
  sendMessage: (relayUrl: string, groupId: string, content: string, replyTo?: GroupMessage) => Promise<void>
  markRead: (relayUrl: string, groupId: string) => void
  setActiveGroup: (key: string | null) => void
  leaveGroup: (relayUrl: string, groupId: string) => Promise<void>
  deleteGroup: (relayUrl: string, groupId: string) => Promise<void>
  updateMetadata: (relayUrl: string, groupId: string, metadata: Partial<Omit<GroupMetadata, 'groupId'>>) => Promise<void>
  inviteMember: (relayUrl: string, groupId: string, pubkey: string, roles?: string[]) => Promise<void>
  removeMember: (relayUrl: string, groupId: string, pubkey: string) => Promise<void>
  createInvite: (relayUrl: string, groupId: string) => Promise<string>
  discover: () => Promise<void>
}

export const useGroupStore = create<GroupState>((set, get) => ({
  rooms: {},
  discoveredGroups: [],
  discoveryLoading: false,
  activeGroupKey: null,
  loadingGroups: false,
  error: null,

  loadJoinedGroups: async (pubkey) => {
    const normalizedPubkey = pubkey.toLowerCase()
    const generation = ++loadGeneration
    if (ownerPubkey !== normalizedPubkey) {
      for (const list of subscriptions.values()) list.forEach((subscription) => subscription.close())
      subscriptions.clear()
      seenEvents.clear()
      ownerPubkey = normalizedPubkey
      const persisted = readPersisted(normalizedPubkey)
      const rooms: Record<string, GroupRoom> = {}
      for (const entry of persisted) {
        const relayUrl = sanitizeRelayUrl(entry.relayUrl)
        if (!relayUrl || !entry.groupId) continue
        rooms[groupKey(relayUrl, entry.groupId)] = makeRoom(relayUrl, entry.groupId, entry)
      }
      set({ rooms, discoveredGroups: [], activeGroupKey: null, error: null })
    }
    set({ loadingGroups: true })
    try {
      const readRelays = [...new Set([
        ...useSettingsStore.getState().getReadRelays(),
        ...useNostrStore.getState().userReadRelays,
      ])].slice(0, 15)
      const events = await nostrPool.query(readRelays, {
        kinds: [NIP29.GROUP_LIST],
        authors: [normalizedPubkey],
        limit: 5,
      }, 5000)
      if (generation !== loadGeneration || ownerPubkey !== normalizedPubkey) return
      const latest = events.sort((a, b) => b.created_at - a.created_at)[0]
      const remote = latest ? parseSimpleGroups(latest) : []
      const merged = new Map<string, GroupListEntry>()
      for (const room of Object.values(get().rooms)) {
        merged.set(groupKey(room.relayUrl, room.groupId), {
          relayUrl: room.relayUrl, groupId: room.groupId, name: room.metadata?.name ?? undefined,
        })
      }
      for (const entry of remote) merged.set(groupKey(entry.relayUrl, entry.groupId), entry)
      const defaultKey = groupKey(DEFAULT_COMMUNITY_RELAY, DEFAULT_COMMUNITY_GROUP_ID)
      if (!merged.has(defaultKey)) {
        merged.set(defaultKey, {
          relayUrl: DEFAULT_COMMUNITY_RELAY,
          groupId: DEFAULT_COMMUNITY_GROUP_ID,
        })
      }
      const nextRooms = { ...get().rooms }
      for (const entry of merged.values()) {
        const key = groupKey(entry.relayUrl, entry.groupId)
        const existing = nextRooms[key]
        if (existing) {
          if (!existing.metadata?.name && entry.name) {
            nextRooms[key] = { ...existing, metadata: { ...(existing.metadata ?? {
              groupId: entry.groupId, picture: null, about: null,
              isPrivate: false, isClosed: false, isRestricted: false, isHidden: false,
            }), name: entry.name } }
          }
        } else {
          nextRooms[key] = makeRoom(entry.relayUrl, entry.groupId, {
            metadata: entry.name ? {
              groupId: entry.groupId, name: entry.name, picture: null, about: null,
              isPrivate: false, isClosed: false, isRestricted: false, isHidden: false,
            } : null,
          })
        }
      }
      set({ rooms: nextRooms })
      persistRooms(nextRooms)
      for (const room of Object.values(nextRooms)) get().subscribeGroup(room.relayUrl, room.groupId)
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      if (generation === loadGeneration) set({ loadingGroups: false })
    }
  },

  reset: () => {
    loadGeneration += 1
    for (const list of subscriptions.values()) list.forEach((subscription) => subscription.close())
    subscriptions.clear()
    seenEvents.clear()
    ownerPubkey = null
    set({ rooms: {}, discoveredGroups: [], discoveryLoading: false, activeGroupKey: null, loadingGroups: false, error: null })
  },

  subscribeGroup: (relayUrl, groupId) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay || !groupId) return
    const key = groupKey(relay, groupId)
    if (subscriptions.has(key)) return
    const room = get().rooms[key]
    if (!room) {
      const rooms = { ...get().rooms, [key]: makeRoom(relay, groupId) }
      set({ rooms })
      persistRooms(rooms)
    }
    const currentOwner = ownerPubkey
    if (currentOwner) {
      void loadCachedGroupMessages(currentOwner, relay, groupId)
        .then((cached) => {
          const current = get().rooms[key]
          if (!current || cached.length === 0) return
          const merged = new Map([...cached, ...current.messages].map((message) => [message.id, message]))
          const messages = [...merged.values()]
            .sort((a, b) => a.createdAt - b.createdAt)
            .slice(-MAX_MESSAGES_PER_GROUP)
          const rooms = { ...get().rooms, [key]: { ...current, messages, lastMessageAt: Math.max(current.lastMessageAt, messages.at(-1)?.createdAt ?? 0) } }
          set({ rooms })
        })
        .catch(() => {
          // A missing or unavailable local cache never blocks relay history.
        })
    }
    const add = (subscription: SubCloser) => {
      const existing = subscriptions.get(key) ?? []
      subscriptions.set(key, [...existing, subscription])
    }
    const messages = nostrPool.subscribe([relay], {
      kinds: [NIP29.CHAT_MESSAGE],
      '#h': [groupId],
      limit: MAX_MESSAGES_PER_GROUP,
    }, {
      onevent: (event) => {
        if (seenEvents.has(event.id) || eventGroupId(event) !== groupId) return
        seenEvents.add(event.id)
        const incoming = asMessage(event)
        const current = get().rooms[key]
        if (!current) return
        const messages = [...current.messages.filter((item) => item.id !== incoming.id), incoming]
          .sort((a, b) => a.createdAt - b.createdAt)
          .slice(-MAX_MESSAGES_PER_GROUP)
        const isIncoming = event.pubkey.toLowerCase() !== useAuthStore.getState().pubkey?.toLowerCase()
        const isActive = get().activeGroupKey === key
        const isNewSinceRead = incoming.createdAt > current.lastSeenAt || (incoming.createdAt === current.lastSeenAt && incoming.id !== current.lastSeenId)
        const unreadCount = isIncoming && !isActive && isNewSinceRead ? current.unreadCount + 1 : current.unreadCount
        const lastSeenAt = isIncoming && isActive
          ? Math.max(current.lastSeenAt, incoming.createdAt)
          : current.lastSeenAt
        const lastSeenId = isIncoming && isActive && incoming.createdAt >= current.lastSeenAt
          ? incoming.id
          : current.lastSeenId
        const rooms = {
          ...get().rooms,
          [key]: {
            ...current,
            messages,
            unreadCount,
            lastSeenAt,
            lastSeenId,
            lastMessageAt: Math.max(current.lastMessageAt, incoming.createdAt),
            error: null,
          },
        }
        set({ rooms })
        const messageOwner = ownerPubkey
        if (messageOwner) {
          void saveCachedGroupMessage(messageOwner, relay, groupId, incoming).catch(() => {
            // Keep the live group usable when IndexedDB is disabled or full.
          })
        }
      },
    })
    add(messages)
    const metadata = nostrPool.subscribe([relay], {
      kinds: [NIP29.GROUP_METADATA],
      '#d': [groupId],
      limit: 1,
    }, {
      onevent: (event) => {
        const parsed = parseGroupMetadata(event)
        if (!parsed) return
        const current = get().rooms[key]
        if (!current) return
        const rooms = { ...get().rooms, [key]: { ...current, metadata: parsed, loading: false, error: null } }
        set({ rooms })
        persistRooms(rooms)
      },
      oneose: () => {
        const current = get().rooms[key]
        if (current?.loading) {
          const rooms = { ...get().rooms, [key]: { ...current, loading: false } }
          set({ rooms })
        }
      },
    })
    add(metadata)
    const admins = nostrPool.subscribe([relay], {
      kinds: [NIP29.GROUP_ADMINS],
      '#d': [groupId],
      limit: 1,
    }, {
      onevent: (event) => {
        const current = get().rooms[key]
        if (!current) return
        const rooms = { ...get().rooms, [key]: { ...current, admins: parseGroupAdmins(event) } }
        set({ rooms })
        persistRooms(rooms)
      },
    })
    add(admins)
    const members = nostrPool.subscribe([relay], {
      kinds: [NIP29.GROUP_MEMBERS],
      '#d': [groupId],
      limit: 1,
    }, {
      onevent: (event) => {
        const current = get().rooms[key]
        if (!current) return
        const rooms = { ...get().rooms, [key]: { ...current, members: parseGroupMembers(event) } }
        set({ rooms })
        persistRooms(rooms)
      },
    })
    add(members)

    // The members snapshot (kind:39002) is optional and can be partial.
    // Resolve this account's membership from the canonical kind:9000/9001 history.
    if (currentOwner) {
      void nostrPool.query([relay], {
        kinds: [NIP29.PUT_USER, NIP29.REMOVE_USER],
        '#h': [groupId],
        '#p': [currentOwner],
        limit: 500,
      }, 5000).then((events) => {
        if (ownerPubkey !== currentOwner || !get().rooms[key]) return
        const membership = parseCurrentGroupMembership(events, currentOwner, groupId)
        const current = get().rooms[key]
        if (!current || membership.updatedAt < current.membershipUpdatedAt) return
        const rooms = {
          ...get().rooms,
          [key]: {
            ...current,
            currentUserMembership: membership.isMember,
            membershipUpdatedAt: membership.updatedAt,
          },
        }
        set({ rooms })
      }).catch(() => {
        // Keep membership unknown; restricted groups remain non-writable until verified.
      })

      const membership = nostrPool.subscribe([relay], {
        kinds: [NIP29.PUT_USER, NIP29.REMOVE_USER],
        '#h': [groupId],
        '#p': [currentOwner],
        limit: 20,
      }, {
        onevent: (event) => {
          if (ownerPubkey !== currentOwner || eventGroupId(event) !== groupId) return
          if (event.kind !== NIP29.PUT_USER && event.kind !== NIP29.REMOVE_USER) return
          if (!event.tags.some((tag) => tag[0] === 'p' && tag[1]?.toLowerCase() === currentOwner)) return
          const current = get().rooms[key]
          if (!current || event.created_at < current.membershipUpdatedAt) return
          const rooms = {
            ...get().rooms,
            [key]: {
              ...current,
              currentUserMembership: event.kind === NIP29.PUT_USER,
              membershipUpdatedAt: event.created_at,
            },
          }
          set({ rooms })
        },
      })
      add(membership)
    }
  },

  unsubscribeGroup: (relayUrl, groupId) => {
    const key = groupKey(relayUrl, groupId)
    subscriptions.get(key)?.forEach((subscription) => subscription.close())
    subscriptions.delete(key)
  },

  addGroup: async (relayUrl, groupId, name) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay || !groupId.trim()) throw new Error('Enter a valid Nostr group relay and group ID.')
    const key = groupKey(relay, groupId.trim())
    const rooms = { ...get().rooms }
    const current = rooms[key]
    rooms[key] = current ?? makeRoom(relay, groupId.trim(), name ? {
      metadata: {
        groupId: groupId.trim(), name, picture: null, about: null,
        isPrivate: false, isClosed: false, isRestricted: false, isHidden: false,
      },
    } : undefined)
    set({ rooms })
    persistRooms(rooms)
    get().subscribeGroup(relay, groupId.trim())
    await publishGroupList(rooms)
  },

  joinGroup: async (relayUrl, groupId, inviteCode) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay) throw new Error('Invalid Nostr group relay URL.')
    const key = groupKey(relay, groupId)
    const metadataEvents = await nostrPool.query([relay], {
      kinds: [NIP29.GROUP_METADATA],
      '#d': [groupId],
      limit: 1,
    }, 5000)
    const metadata = metadataEvents.map(parseGroupMetadata).find(Boolean) ?? get().rooms[key]?.metadata ?? null
    if (metadata?.isClosed && !inviteCode) {
      throw new Error('This group is closed. An invite code is required.')
    }
    const event = buildJoinTemplate(groupId, inviteCode)
    await signAndPublish(relay, event)
    await get().addGroup(relay, groupId, metadata?.name ?? undefined)
  },

  createGroup: async (relayUrl, params) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay) throw new Error('Enter a valid group relay URL.')
    const groupId = randomGroupId()
    await signAndPublish(relay, buildGroupTemplate(NIP29.CREATE_GROUP, groupId))
    await signAndPublish(relay, buildMetadataTemplate(groupId, {
      name: params.name.trim(),
      about: params.about?.trim() || null,
      picture: params.picture?.trim() || null,
      isPrivate: Boolean(params.isPrivate),
      isClosed: Boolean(params.isClosed),
      isRestricted: Boolean(params.isRestricted),
      isHidden: Boolean(params.isHidden),
    }))
    await get().addGroup(relay, groupId, params.name.trim())
    return groupId
  },

  sendMessage: async (relayUrl, groupId, content, replyTo) => {
    const clean = content.trim()
    if (!clean) return
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay) throw new Error('Invalid group relay URL.')
    const signer = useAuthStore.getState().signer
    if (!signer?.canSign) throw new Error('Sign in with a signer to send a group message.')
    const roomKeyValue = groupKey(relay, groupId)
    const current = get().rooms[roomKeyValue]
    const senderPubkey = useAuthStore.getState().pubkey?.toLowerCase()
    const previousEventIds = (current?.messages ?? [])
      .slice(-50)
      .filter((message) => message.senderPubkey.toLowerCase() !== senderPubkey)
      .slice(-3)
      .map((message) => message.id)
    const replyEvent = replyTo ? { id: replyTo.id, pubkey: replyTo.senderPubkey } : undefined
    const event = await signer.signEvent(
      buildChatMessageTemplate(groupId, relay, clean, replyEvent, previousEventIds),
    )
    const results = await nostrPool.publish([relay], event)
    if (!hasPublishOk(results)) throw new Error(results.find((result) => result.reason)?.reason || 'The group relay did not confirm the message.')
    const latestRoom = get().rooms[roomKeyValue]
    if (latestRoom && !latestRoom.messages.some((item) => item.id === event.id)) {
      const message = asMessage(event)
      const rooms = {
        ...get().rooms,
        [roomKeyValue]: {
          ...latestRoom,
          messages: [...latestRoom.messages, message].slice(-MAX_MESSAGES_PER_GROUP),
          lastMessageAt: Math.max(latestRoom.lastMessageAt, message.createdAt),
        },
      }
      set({ rooms })
    }
  },

  markRead: (relayUrl, groupId) => {
    const key = groupKey(relayUrl, groupId)
    const current = get().rooms[key]
    if (!current) return
    const lastMessage = current.messages.at(-1)
    const rooms = { ...get().rooms, [key]: { ...current, unreadCount: 0, lastSeenId: lastMessage?.id ?? current.lastSeenId, lastSeenAt: Math.max(current.lastSeenAt, lastMessage?.createdAt ?? 0) } }
    set({ rooms })
    persistRooms(rooms)
  },

  setActiveGroup: (key) => set({ activeGroupKey: key }),

  leaveGroup: async (relayUrl, groupId) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay) throw new Error('Invalid group relay URL.')
    await signAndPublish(relay, buildGroupTemplate(NIP29.LEAVE_REQUEST, groupId))
    get().unsubscribeGroup(relay, groupId)
    const rooms = { ...get().rooms }
    delete rooms[groupKey(relay, groupId)]
    set({ rooms, activeGroupKey: null })
    persistRooms(rooms)
    await publishGroupList(rooms)
  },

  deleteGroup: async (relayUrl, groupId) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay) throw new Error('Invalid group relay URL.')
    await signAndPublish(relay, buildGroupTemplate(NIP29.DELETE_GROUP, groupId))
    get().unsubscribeGroup(relay, groupId)
    const rooms = { ...get().rooms }
    delete rooms[groupKey(relay, groupId)]
    set({ rooms, activeGroupKey: null })
    persistRooms(rooms)
    await publishGroupList(rooms)
  },

  updateMetadata: async (relayUrl, groupId, metadata) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay) throw new Error('Invalid group relay URL.')
    const key = groupKey(relay, groupId)
    const current = get().rooms[key]
    if (!current?.metadata) {
      throw new Error('Current group metadata has not loaded yet. Wait for the relay state before editing this group.')
    }
    // NIP-29 kind:9002 carries the complete group metadata. Merge locally so
    // changing a visible field cannot silently clear flags or unknown metadata tags.
    const completeMetadata: GroupMetadata = { ...current.metadata, ...metadata }
    await signAndPublish(relay, buildMetadataTemplate(groupId, completeMetadata))
    const updated = { ...current, metadata: completeMetadata }
    const rooms = { ...get().rooms, [key]: updated }
    set({ rooms })
    persistRooms(rooms)
  },

  inviteMember: async (relayUrl, groupId, pubkey, roles = []) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay) throw new Error('Invalid group relay URL.')
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error('Enter a valid 64-character public key.')
    await signAndPublish(relay, buildPutUserTemplate(groupId, pubkey.toLowerCase(), roles))
  },

  removeMember: async (relayUrl, groupId, pubkey) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay) throw new Error('Invalid group relay URL.')
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error('Enter a valid 64-character public key.')
    await signAndPublish(relay, buildRemoveUserTemplate(groupId, pubkey.toLowerCase()))
  },

  createInvite: async (relayUrl, groupId) => {
    const relay = sanitizeRelayUrl(relayUrl)
    if (!relay) throw new Error('Invalid group relay URL.')
    const code = randomInviteCode()
    await signAndPublish(relay, buildInviteTemplate(groupId, code))
    return code
  },

  discover: async () => {
    if (get().discoveryLoading) return
    set({ discoveryLoading: true, discoveredGroups: [] })
    try {
      const relayUrls = [...new Set([
        DEFAULT_COMMUNITY_RELAY,
        ...Object.values(get().rooms).map((room) => room.relayUrl),
      ])]
      const joined = new Set(Object.keys(get().rooms))
      const results: DiscoveredGroup[] = []
      for (const relayUrl of relayUrls) {
        const [metadataEvents, memberEvents] = await Promise.all([
          nostrPool.query([relayUrl], { kinds: [NIP29.GROUP_METADATA], limit: 200 }, 5000),
          nostrPool.query([relayUrl], { kinds: [NIP29.GROUP_MEMBERS], limit: 200 }, 5000),
        ])
        const membersByGroup = new Map<string, string[]>()
        for (const event of memberEvents) {
          const groupId = event.tags.find((tag) => tag[0] === 'd' && tag[1])?.[1]
          if (groupId) membersByGroup.set(groupId, parseGroupMembers(event))
        }
        for (const event of metadataEvents) {
          const metadata = parseGroupMetadata(event)
          if (!metadata) continue
          const key = groupKey(relayUrl, metadata.groupId)
          if (joined.has(key) || results.some((entry) => groupKey(entry.relayUrl, entry.metadata.groupId) === key)) continue
          results.push({ relayUrl, metadata, members: membersByGroup.get(metadata.groupId) ?? [] })
        }
      }
      set({ discoveredGroups: results.sort((a, b) => b.members.length - a.members.length) })
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      set({ discoveryLoading: false })
    }
  },
}))
