import { create } from 'zustand'
import type { Event } from 'nostr-tools/pure'
import { nostrPool } from '../nostr/pool'
import { sanitizeRelayUrl } from '../sanitize'
import { uploadToBlossom } from '../nostr/blossom'
import {
  KIND_STORY, STORY_READ_KINDS, STORY_WINDOW_SECONDS,
  buildStoryDeletionTags, buildStoryTags, buildStoryViewReceiptTags,
  parseStoryEvent, parseStoryViewReceipt,
  type StoryItem, type StoryTextOverlay,
} from '../nostr/stories'
import { createGiftWrappedRumorPair, unwrapGiftWrap } from '../nostr/nip17'
import { useAuthStore } from './useAuthStore'
import { useSettingsStore } from './useSettingsStore'

const SEEN_STORAGE_PREFIX = 'postilla_web_story_seen_v1:'
const MAX_SEEN_STORIES = 1000

export interface PublishStoryOptions {
  caption: string
  title?: string
  alt?: string
  contentWarning?: string
  overlays?: StoryTextOverlay[]
  keep?: boolean
}

export interface StorySubscriptionOptions {
  currentUserPubkey: string
  followedPubkeys: string[]
  readRelays: string[]
  dmRelays: string[]
}

export interface StoryState {
  stories: Record<string, StoryItem>
  seenByAccount: Record<string, string[]>
  viewersByStory: Record<string, Record<string, number>>
  deletedByAuthor: Record<string, string[]>
  loading: boolean
  addStoryEvent: (event: Event) => void
  markSeen: (account: string, storyId: string) => void
  isSeen: (account: string, storyId: string) => boolean
  subscribeStories: (options: StorySubscriptionOptions) => () => void
  publishStory: (file: File, options: PublishStoryOptions) => Promise<StoryItem>
  sendStoryReply: (story: StoryItem, text: string) => Promise<void>
  sendViewReceipt: (story: StoryItem) => Promise<void>
  deleteStory: (story: StoryItem) => Promise<void>
  removeStory: (storyId: string) => void
}

function loadSeen(account: string): string[] {
  try {
    const raw = localStorage.getItem(SEEN_STORAGE_PREFIX + account)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string' && /^[0-9a-f]{64}$/i.test(id)).slice(-MAX_SEEN_STORIES)
      : []
  } catch {
    return []
  }
}

function persistSeen(account: string, ids: string[]) {
  try {
    localStorage.setItem(SEEN_STORAGE_PREFIX + account, JSON.stringify(ids.slice(-MAX_SEEN_STORIES)))
  } catch {
    // Storage may be unavailable in private mode; in-memory state still works.
  }
}

function uniqueSafeRelays(values: string[]): string[] {
  return [...new Set(values.map(sanitizeRelayUrl).filter((value): value is string => Boolean(value)))].slice(0, 20)
}

async function resolveInboxRelays(authorPubkey: string): Promise<string[]> {
  const settings = useSettingsStore.getState()
  const discovery = uniqueSafeRelays([...settings.getReadRelays(), ...settings.searchRelays])
  const lists = await nostrPool.query(discovery, { kinds: [10050], authors: [authorPubkey], limit: 5 }, 6500)
  const latest = [...lists].sort((a, b) => b.created_at - a.created_at)[0]
  return [...new Set((latest?.tags ?? [])
    .filter((tag) => tag[0] === 'relay' && tag[1])
    .map((tag) => sanitizeRelayUrl(tag[1]))
    .filter((url): url is string => Boolean(url)))].slice(0, 10)
}

function recordDeletion(setState: (updater: (state: StoryState) => Partial<StoryState>) => void, event: Event) {
  const ids = event.tags.filter((tag) => tag[0] === 'e' && tag[1]).map((tag) => tag[1].toLowerCase())
  if (ids.length === 0) return
  setState((state) => {
    const nextDeleted = { ...state.deletedByAuthor }
    const authorIds = new Set(nextDeleted[event.pubkey] ?? [])
    for (const id of ids) authorIds.add(id)
    nextDeleted[event.pubkey] = [...authorIds].slice(-MAX_SEEN_STORIES)
    const nextStories = { ...state.stories }
    for (const id of ids) {
      if (nextStories[id]?.author === event.pubkey) delete nextStories[id]
    }
    return { deletedByAuthor: nextDeleted, stories: nextStories }
  })
}

export const useStoryStore = create<StoryState>((set, get) => ({
  stories: {},
  seenByAccount: {},
  viewersByStory: {},
  deletedByAuthor: {},
  loading: false,

  addStoryEvent: (event) => {
    const story = parseStoryEvent(event)
    if (!story) return
    const state = get()
    if ((state.deletedByAuthor[story.author] ?? []).includes(story.id)) return
    if (state.stories[story.id]?.createdAt >= story.createdAt) return
    set((current) => ({ stories: { ...current.stories, [story.id]: story } }))
  },

  markSeen: (account, storyId) => {
    const cleanAccount = account.toLowerCase()
    const previous = get().seenByAccount[cleanAccount] ?? loadSeen(cleanAccount)
    if (previous.includes(storyId)) return
    const next = [...previous, storyId].slice(-MAX_SEEN_STORIES)
    set((state) => ({ seenByAccount: { ...state.seenByAccount, [cleanAccount]: next } }))
    persistSeen(cleanAccount, next)
  },

  isSeen: (account, storyId) => {
    if (!account) return false
    const cleanAccount = account.toLowerCase()
    return (get().seenByAccount[cleanAccount] ?? loadSeen(cleanAccount)).includes(storyId)
  },

  subscribeStories: (options) => {
    const account = options.currentUserPubkey.toLowerCase()
    const authors = [...new Set([account, ...options.followedPubkeys.map((p) => p.toLowerCase())])]
      .filter((p) => /^[0-9a-f]{64}$/.test(p))
      .slice(0, 500)
    const readRelays = uniqueSafeRelays(options.readRelays)
    const dmRelays = uniqueSafeRelays(options.dmRelays)
    let closed = false
    const subscriptions: Array<{ close: () => void }> = []

    set((state) => ({
      loading: true,
      seenByAccount: state.seenByAccount[account]
        ? state.seenByAccount
        : { ...state.seenByAccount, [account]: loadSeen(account) },
    }))

    const ingest = (event: Event) => {
      if (closed) return
      if (event.kind === 5) {
        recordDeletion(set, event)
        return
      }
      get().addStoryEvent(event)
    }

    if (readRelays.length > 0 && authors.length > 0) {
      void Promise.all([
        nostrPool.query(readRelays, {
          kinds: [...STORY_READ_KINDS], authors,
          since: Math.floor(Date.now() / 1000) - STORY_WINDOW_SECONDS, limit: 500,
        }, 7000),
        nostrPool.query(readRelays, {
          kinds: [5], authors,
          since: Math.floor(Date.now() / 1000) - STORY_WINDOW_SECONDS, limit: 300,
        }, 5000),
      ]).then(([storyEvents, deletionEvents]) => {
        if (closed) return
        deletionEvents.forEach((event) => recordDeletion(set, event))
        storyEvents.forEach((event) => ingest(event))
      }).catch(() => {
        // Keep live subscriptions active if relay history is unavailable.
      }).finally(() => {
        if (!closed) set({ loading: false })
      })

      subscriptions.push(nostrPool.subscribe(readRelays, {
        kinds: [...STORY_READ_KINDS],
        authors,
        since: Math.floor(Date.now() / 1000) - STORY_WINDOW_SECONDS,
      }, { onevent: ingest }))
      subscriptions.push(nostrPool.subscribe(readRelays, {
        kinds: [5], authors,
        since: Math.floor(Date.now() / 1000) - STORY_WINDOW_SECONDS,
      }, { onevent: ingest }))
    } else {
      set({ loading: false })
    }

    const signer = useAuthStore.getState().signer
    if (signer?.canEncrypt && dmRelays.length > 0) {
      subscriptions.push(nostrPool.subscribe(dmRelays, {
        kinds: [1059], '#p': [account],
        since: Math.floor(Date.now() / 1000) - STORY_WINDOW_SECONDS, limit: 200,
      }, {
        onevent: (wrap) => {
          void unwrapGiftWrap(wrap, signer).then((rumor) => {
            if (closed || !rumor || rumor.kind !== 1417) return
            const receipt = parseStoryViewReceipt({
              kind: rumor.kind,
              pubkey: rumor.senderPubkey,
              created_at: rumor.createdAt,
              content: rumor.content,
              tags: rumor.tags,
            } as Event, account)
            if (!receipt) return
            // Keep receipts even if the corresponding Story has not arrived yet.
            // Android uses the same delayed-association behavior for viewer lists.
            const acceptedIds = receipt.storyIds
            if (acceptedIds.length === 0) return
            set((state) => {
              const next = { ...state.viewersByStory }
              for (const id of acceptedIds) {
                const viewers = { ...(next[id] ?? {}) }
                if (viewers[receipt.viewerPubkey] === undefined || viewers[receipt.viewerPubkey] < receipt.viewedAt) {
                  viewers[receipt.viewerPubkey] = receipt.viewedAt
                }
                next[id] = viewers
              }
              return { viewersByStory: next }
            })
          }).catch(() => {
            // Invalid or undecryptable private receipts are ignored.
          })
        },
      }))
    }

    return () => {
      closed = true
      subscriptions.forEach((subscription) => subscription.close())
      set({ loading: false })
    }
  },

  publishStory: async (file, options) => {
    const signer = useAuthStore.getState().signer
    if (!signer?.canSign) {
      useAuthStore.getState().openAuthModal()
      throw new Error('Sign in with a Nostr signer to publish a Story.')
    }
    if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
      throw new Error('Choose an image or a video file.')
    }
    const settings = useSettingsStore.getState()
    const uploaded = await uploadToBlossom(file, file.type, signer, settings.blossomServers)
    let dim: string | undefined
    if (file.type.startsWith('image/') && typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file)
        dim = `${bitmap.width}x${bitmap.height}`
        bitmap.close()
      } catch {
        // Optional media dimensions.
      }
    }
    const createdAt = Math.floor(Date.now() / 1000)
    const tags = buildStoryTags({
      url: uploaded.url, mimeType: uploaded.type || file.type,
      sha256: uploaded.sha256, size: uploaded.size, dim,
      alt: options.alt, caption: options.caption, title: options.title,
      contentWarning: options.contentWarning, overlays: options.overlays,
      keep: options.keep, createdAt,
    })
    const event = await signer.signEvent({
      kind: KIND_STORY, created_at: createdAt, tags, content: options.caption.trim(),
    })
    const writeRelays = settings.getWriteRelays()
    if (writeRelays.length === 0) throw new Error('Add at least one write relay before publishing a Story.')
    const results = await nostrPool.publish(writeRelays, event)
    if (!results.some((result) => result.ok)) {
      throw new Error('No configured relay confirmed the Story. The media upload may still exist on Blossom.')
    }
    const story = parseStoryEvent(event)
    if (!story) throw new Error('The signed Story did not pass Postilla validation.')
    set((state) => ({ stories: { ...state.stories, [story.id]: story } }))
    return story
  },

  sendStoryReply: async (story, text) => {
    const message = text.trim()
    if (!message) return
    const signer = useAuthStore.getState().signer
    if (!signer?.canEncrypt) throw new Error('This signer does not support NIP-44 encrypted replies.')
    const recipientRelays = await resolveInboxRelays(story.author)
    if (recipientRelays.length === 0) {
      throw new Error('This account has not published NIP-17 inbox relays (kind 10050).')
    }
    const { recipientWrap, selfWrap } = await createGiftWrappedRumorPair(
      signer, story.author, 14,
      [['p', story.author], ['e', story.id], ['k', String(story.kind)]],
      message,
    )
    const delivered = await nostrPool.publish(recipientRelays, recipientWrap)
    if (!delivered.some((result) => result.ok)) {
      throw new Error('No recipient inbox relay confirmed the private Story reply.')
    }
    const ownRelays = useSettingsStore.getState().dmRelays
    if (ownRelays.length > 0) void nostrPool.publish(ownRelays, selfWrap)
  },

  sendViewReceipt: async (story) => {
    const settings = useSettingsStore.getState()
    if (!settings.storyViewReceiptsEnabled) return
    const signer = useAuthStore.getState().signer
    if (!signer?.canEncrypt || story.author === signer.pubkey.toLowerCase()) return
    const recipientRelays = await resolveInboxRelays(story.author)
    if (recipientRelays.length === 0) return
    const tags = buildStoryViewReceiptTags([story.id], story.author)
    if (!tags) return
    const { recipientWrap } = await createGiftWrappedRumorPair(signer, story.author, 1417, tags, '')
    await nostrPool.publish(recipientRelays, recipientWrap)
  },

  deleteStory: async (story) => {
    const signer = useAuthStore.getState().signer
    if (!signer?.canSign || signer.pubkey.toLowerCase() !== story.author) {
      throw new Error('Only the author can delete this Story.')
    }
    const settings = useSettingsStore.getState()
    const writeRelays = settings.getWriteRelays()
    if (writeRelays.length === 0) throw new Error('Add at least one write relay before deleting a Story.')
    const deletion = await signer.signEvent({
      kind: 5,
      created_at: Math.floor(Date.now() / 1000),
      tags: buildStoryDeletionTags([story]),
      content: '',
    })
    const results = await nostrPool.publish(writeRelays, deletion)
    if (!results.some((result) => result.ok)) throw new Error('No write relay confirmed the Story deletion.')
    set((state) => {
      const deleted = new Set(state.deletedByAuthor[story.author] ?? [])
      deleted.add(story.id)
      const nextStories = { ...state.stories }
      delete nextStories[story.id]
      return {
        stories: nextStories,
        deletedByAuthor: { ...state.deletedByAuthor, [story.author]: [...deleted].slice(-MAX_SEEN_STORIES) },
      }
    })
  },

  removeStory: (storyId) => {
    set((state) => {
      const next = { ...state.stories }
      delete next[storyId]
      return { stories: next }
    })
  },
}))
