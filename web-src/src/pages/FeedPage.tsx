import { useEffect, useMemo, useState } from 'react'
import {
  Flame,
  Users,
  Globe,
  TrendingUp,
  Network,
  Loader2,
  ShieldCheck,
  RefreshCw,
  ArrowUp,
} from 'lucide-react'
import type { Event } from 'nostr-tools/pure'
import { evaluateNoteSpam, isTopLevelNote } from '../lib/nostr/spamFilter'
import { useAuthStore } from '../lib/store/useAuthStore'
import { useNostrStore, type FeedTab } from '../lib/store/useNostrStore'
import { useSettingsStore } from '../lib/store/useSettingsStore'
import { t } from '../lib/i18n'
import { Composer } from '../components/Composer'
import { NoteCard } from '../components/NoteCard'
import { StoriesRail } from '../components/StoriesRail'
import { useStoryStore } from '../lib/store/useStoryStore'

function FeedSkeleton() {
  return (
    <div className="divide-y divide-[var(--postilla-border)]">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="px-4 py-4 flex gap-3 animate-pulse">
          <div className="w-10 h-10 rounded-full bg-[#1c1e26] shrink-0" />
          <div className="flex-1 space-y-2.5 pt-1">
            <div className="flex gap-2">
              <div className="h-3.5 w-28 rounded bg-[#1c1e26]" />
              <div className="h-3.5 w-12 rounded bg-[#181920]" />
            </div>
            <div className="h-3.5 w-full rounded bg-[#181920]" />
            <div className="h-3.5 w-4/5 rounded bg-[#181920]" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function FeedPage() {
  const pubkey = useAuthStore((s) => s.pubkey)
  const language = useSettingsStore((s) => s.language)
  const relayEntries = useSettingsStore((s) => s.relays)
  const dmRelays = useSettingsStore((s) => s.dmRelays)
  const subscribeStories = useStoryStore((s) => s.subscribeStories)
  const fetchProfiles = useNostrStore((s) => s.fetchProfiles)
  const storyReadRelays = useMemo(() => relayEntries.filter((relay) => relay.read).map((relay) => relay.url), [relayEntries])
  const tab = useNostrStore((s) => s.activeFeedTab)
  const setTab = useNostrStore((s) => s.setActiveFeedTab)
  const showRepliesInFollows = useNostrStore((s) => s.showRepliesInFollows)
  const setShowRepliesInFollows = useNostrStore((s) => s.setShowRepliesInFollows)
  const follows = useNostrStore((s) => s.follows)
  const userReadRelays = useNostrStore((s) => s.userReadRelays)
  const extendedAuthors = useNostrStore((s) => s.extendedAuthors)
  const loadingExtendedGraph = useNostrStore((s) => s.loadingExtendedGraph)
  const loadingMore = useNostrStore((s) => s.loadingMore)
  const events = useNostrStore((s) => s.events)
  const deletedEventIds = useNostrStore((s) => s.deletedEventIds)
  const firewispFeedIds = useNostrStore((s) => s.firewispFeedIds)
  const followingFeedIds = useNostrStore((s) => s.followingFeedIds)
  const extendedFeedIds = useNostrStore((s) => s.extendedFeedIds)
  const trendingFeedIds = useNostrStore((s) => s.trendingFeedIds)
  const globalFeedIds = useNostrStore((s) => s.globalFeedIds)
  const pendingCount = useNostrStore((s) => s.pendingFeedIds[s.activeFeedTab]?.length || 0)
  const loadingFeed = useNostrStore((s) => s.loadingFeed)
  const subscribeFeed = useNostrStore((s) => s.subscribeFeed)
  const flushPendingFeed = useNostrStore((s) => s.flushPendingFeed)
  const loadOlderFeed = useNostrStore((s) => s.loadOlderFeed)
  const clearFeedTab = useNostrStore((s) => s.clearFeedTab)
  const isEventMuted = useNostrStore((s) => s.isEventMuted)
  const spamFilterEnabled = useSettingsStore((s) => s.spamFilterEnabled)
  const hideRepliesInExplore = useSettingsStore((s) => s.hideRepliesInExplore)
  const requirePowInExplore = useSettingsStore((s) => s.requirePowInExplore)
  const setSpamFilterEnabled = useSettingsStore((s) => s.setSpamFilterEnabled)

  const [refreshTick, setRefreshTick] = useState(0)
  const [trendingFilter, setTrendingFilter] = useState<'all' | 'posts' | 'images' | 'videos' | 'articles'>('all')
  const [noMoreOlder, setNoMoreOlder] = useState(false)

  useEffect(() => {
    setNoMoreOlder(false)
    return subscribeFeed(tab)
  }, [tab, pubkey, follows.length, userReadRelays.length, extendedAuthors.length, refreshTick, subscribeFeed])

  useEffect(() => {
    if (!pubkey) return
    const stopStories = subscribeStories({
      currentUserPubkey: pubkey,
      followedPubkeys: follows,
      readRelays: storyReadRelays,
      dmRelays,
    })
    void fetchProfiles([...new Set([pubkey, ...follows])])
    return stopStories
  }, [pubkey, follows, storyReadRelays, dmRelays, subscribeStories, fetchProfiles])

  const handleRefresh = () => {
    setNoMoreOlder(false)
    clearFeedTab(tab)
    setRefreshTick((n) => n + 1)
  }

  const handleShowNew = () => {
    flushPendingFeed(tab)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleLoadOlder = async () => {
    const added = await loadOlderFeed(tab)
    if (added === 0) setNoMoreOlder(true)
  }

  const sourceIds =
    tab === 'firewisp'
      ? firewispFeedIds
      : tab === 'following'
        ? followingFeedIds
        : tab === 'extended'
          ? extendedFeedIds
          : tab === 'trending'
            ? trendingFeedIds
            : globalFeedIds
  const ids = tab !== 'trending' || trendingFilter === 'all' ? sourceIds : sourceIds.filter((id) => {
    const kind = events[id]?.kind
    if (trendingFilter === 'posts') return kind === 1
    if (trendingFilter === 'images') return kind === 20
    if (trendingFilter === 'videos') return kind === 21 || kind === 22 || kind === 34235 || kind === 34236
    return kind === 30023
  })

  const { items, spamBlockedCount } = useMemo(() => {
    const out: Array<{ event: Event; repostedBy?: string }> = []
    const seen = new Set<string>()
    const seenContentAuthors = new Map<string, Set<string>>()
    const authorCounts = new Map<string, number>()
    const followSet = new Set(follows.map((p) => p.toLowerCase()))
    const myPk = pubkey?.toLowerCase()
    let blocked = 0

    const shouldSpamFilter = (tab === 'global' || tab === 'trending') && spamFilterEnabled

    for (const id of ids) {
      if (deletedEventIds[id]) continue
      const ev = events[id]
      if (!ev || isEventMuted(ev)) continue

      // STRICT FOLLOWS GATE: never render unfollowed accounts inside Follows
      if (tab === 'following') {
        const evAuthor = ev.pubkey.toLowerCase()
        if (evAuthor !== myPk && !followSet.has(evAuthor)) continue
      }

      let targetEv: Event = ev
      let repostedBy: string | undefined
      if (ev.kind === 6) {
        const targetId = ev.tags.find((t) => t[0] === 'e' && t[1])?.[1]
        const inner = targetId ? events[targetId] : undefined
        if (!inner || deletedEventIds[inner.id] || isEventMuted(inner)) continue
        targetEv = inner
        repostedBy = ev.pubkey
      }

      if (seen.has(targetEv.id)) continue

      // Hide replies in Follows when user has "Hide replies" active (Jumble-style clean feed)
      if (
        tab === 'following' &&
        !showRepliesInFollows &&
        !repostedBy &&
        targetEv.kind === 1 &&
        !isTopLevelNote(targetEv)
      ) {
        continue
      }

      if (
        (tab === 'global' || tab === 'trending') &&
        hideRepliesInExplore &&
        targetEv.kind === 1 &&
        !isTopLevelNote(targetEv)
      ) {
        continue
      }

      if (shouldSpamFilter) {
        const verdict = evaluateNoteSpam(targetEv, {
          myPubkey: pubkey,
          follows: followSet,
          seenContentAuthors,
          authorCounts,
          maxPerAuthor: 2,
          requirePowBits: tab === 'global' && requirePowInExplore ? 12 : 0,
        })
        if (verdict.isSpam) {
          blocked++
          continue
        }
      }

      seen.add(targetEv.id)
      out.push({ event: targetEv, repostedBy })
    }
    return { items: out, spamBlockedCount: blocked }
  }, [
    ids,
    events,
    deletedEventIds,
    isEventMuted,
    tab,
    showRepliesInFollows,
    spamFilterEnabled,
    hideRepliesInExplore,
    requirePowInExplore,
    pubkey,
    follows,
  ])

  return (
    <div>
      {/* Sticky Feed Tabs */}
      <div className="sticky top-[52px] md:top-0 z-20 bg-[var(--postilla-bg)]/90 backdrop-blur-md border-b border-[var(--postilla-border)] flex overflow-x-auto text-xs sm:text-sm font-medium">
        {(
          [
            ['global', t(language, 'forYou'), Globe],
            ['trending', t(language, 'trending'), TrendingUp],
            ['following', t(language, 'follows'), Users],
            ['extended', t(language, 'extended'), Network],
          ] as [FeedTab, string, typeof Flame][]
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`flex-1 min-w-[76px] py-3.5 px-2 flex items-center justify-center gap-1.5 border-b-2 transition whitespace-nowrap cursor-pointer ${
              tab === id
                ? 'border-[var(--postilla-accent)] text-white'
                : 'border-transparent text-[var(--postilla-secondary)] hover:text-white'
            }`}
          >
            <Icon className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${tab === id ? 'text-[var(--postilla-accent)]' : ''}`} />
            {label}
          </button>
        ))}
      </div>

      <StoriesRail />

      {tab === 'trending' && (
        <div className="flex gap-2 overflow-x-auto border-b border-[var(--postilla-border)] px-3 py-2">
          {([
            ['all', t(language, 'all')],
            ['posts', t(language, 'posts')],
            ['images', t(language, 'images')],
            ['videos', t(language, 'videosFilter')],
            ['articles', t(language, 'articlesFilter')],
          ] as const).map(([id, label]) => (
            <button key={id} onClick={() => setTrendingFilter(id)} className={`shrink-0 rounded-full border px-3 py-1 text-xs ${trendingFilter === id ? 'border-[var(--postilla-accent)] bg-[var(--postilla-accent)]/15 text-[var(--postilla-accent)]' : 'border-[var(--postilla-border)] text-[var(--postilla-secondary)]'}`}>{label}</button>
          ))}
        </div>
      )}

      {/* Status + Controls Strip */}
      <div className="px-4 py-2 border-b border-[var(--postilla-border)] bg-[var(--postilla-surface)]/80 flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 text-[var(--postilla-secondary)] min-w-0 truncate">
          {tab === 'extended' ? (
            <>
              <Network className="w-3.5 h-3.5 text-[var(--postilla-accent)] shrink-0" />
              <span className="truncate">
                {loadingExtendedGraph
                  ? 'Building your 2-hop Web of Trust graph…'
                  : extendedAuthors.length > 0
                    ? `2-hop Web of Trust · ${extendedAuthors.length} accounts endorsed by your follows`
                    : 'Sign in and follow accounts to build your spam-free 2-hop Extended feed.'}
              </span>
            </>
          ) : tab === 'following' ? (
            <>
              <Users className="w-3.5 h-3.5 text-[var(--postilla-accent)] shrink-0" />
              <span className="truncate">
                {pubkey
                  ? `Following ${follows.length.toLocaleString()} accounts`
                  : 'Sign in to view posts from accounts you follow.'}
              </span>
            </>
          ) : tab === 'firewisp' ? (
            <>
              <Flame className="w-3.5 h-3.5 text-[var(--postilla-accent)] shrink-0" />
              <span className="truncate">Postilla anti-spam relay (wss://firewisp.relay.rtard.de)</span>
            </>
          ) : (
            <>
              <ShieldCheck
                className={`w-3.5 h-3.5 shrink-0 ${spamFilterEnabled ? 'text-emerald-400' : 'text-[#6f6d66]'}`}
              />
              <span className="truncate">
                {tab === 'trending'
                  ? 'Curated trending notes (trending.relays.land)'
                  : spamFilterEnabled
                    ? spamBlockedCount > 0
                      ? `Curated Explore · ${spamBlockedCount} filtered`
                      : 'Curated Explore (anti-spam ON)'
                    : 'Anti-spam filter paused'}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {tab === 'following' && pubkey && (
            <button
              onClick={() => setShowRepliesInFollows(!showRepliesInFollows)}
              className="text-[11px] text-[var(--postilla-accent)] hover:underline cursor-pointer"
            >
              {showRepliesInFollows ? 'Hide replies' : 'Show replies'}
            </button>
          )}
          {tab === 'global' && (
            <button
              onClick={() => setSpamFilterEnabled(!spamFilterEnabled)}
              className="text-[11px] text-[var(--postilla-accent)] hover:underline cursor-pointer"
            >
              {spamFilterEnabled ? 'Pause' : 'Enable'}
            </button>
          )}
          <button
            onClick={handleRefresh}
            className="text-[11px] text-[var(--postilla-secondary)] hover:text-white flex items-center gap-1 cursor-pointer"
            title="Refresh feed from relays"
          >
            <RefreshCw className={`w-3 h-3 ${loadingFeed ? 'animate-spin text-[var(--postilla-accent)]' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <Composer />

      {/* Jumble-style buffered new-notes pill (zero scroll jumping while reading!) */}
      {pendingCount > 0 && (
        <div className="sticky top-[102px] md:top-[52px] z-20 flex justify-center py-2 pointer-events-none">
          <button
            onClick={handleShowNew}
            className="pointer-events-auto px-4 py-1.5 rounded-full bg-[var(--postilla-accent)] hover:bg-[var(--postilla-accent-hover)] text-white text-xs font-semibold shadow-lg shadow-black/40 flex items-center gap-1.5 transition cursor-pointer"
          >
            <ArrowUp className="w-3.5 h-3.5" />
            Show {pendingCount} new {pendingCount === 1 ? 'note' : 'notes'}
          </button>
        </div>
      )}

      {loadingFeed && items.length === 0 && <FeedSkeleton />}

      {!loadingFeed && items.length === 0 && (
        <div className="py-16 px-6 text-center space-y-2">
          <p className="text-sm text-[var(--postilla-secondary)] font-medium">
            {tab === 'firewisp'
              ? 'No posts found on the selected relay yet.'
              : tab === 'following'
                ? pubkey
                  ? 'No recent notes from your follows loaded yet.'
                  : 'Sign in and follow people on Nostr to fill your Follows feed.'
                : 'No notes received from your configured relays yet.'}
          </p>
          <p className="text-xs text-[var(--postilla-secondary)]">
            {tab === 'firewisp' &&
              'Postilla Relay requires 12-bit NIP-13 PoW on public posts (mined automatically by Postilla).'}
          </p>
        </div>
      )}

      <div>
        {items.map(({ event, repostedBy }) => (
          <NoteCard
            key={`${event.id}-${repostedBy || 'orig'}`}
            event={event}
            repostedByPubkey={repostedBy}
          />
        ))}
      </div>

      {/* Pagination: Load older notes */}
      {items.length > 0 && tab !== 'trending' && (
        <div className="py-6 flex justify-center">
          {noMoreOlder ? (
            <span className="text-xs text-[#6f6d66]">{t(language, 'noOlderNotes')}</span>
          ) : (
            <button
              disabled={loadingMore}
              onClick={() => void handleLoadOlder()}
              className="px-5 py-2 rounded-xl bg-[var(--postilla-inset)] hover:bg-[#1e212c] border border-[var(--postilla-border-strong)] text-xs font-medium text-[var(--postilla-secondary)] disabled:opacity-50 flex items-center gap-2 transition cursor-pointer"
            >
              {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--postilla-accent)]" />}
              {loadingMore ? t(language, 'loadingOlderNotes') : t(language, 'loadOlderNotes')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
