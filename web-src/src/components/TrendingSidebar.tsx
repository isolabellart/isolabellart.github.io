import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { TrendingUp } from 'lucide-react'
import { useAuthStore } from '../lib/store/useAuthStore'
import { useNostrStore } from '../lib/store/useNostrStore'
import { evaluateNoteSpam, isTopLevelNote } from '../lib/nostr/spamFilter'
import { t } from '../lib/i18n'
import type { PostillaLanguage } from '../lib/store/useSettingsStore'

export function TrendingSidebar({ language }: { language: PostillaLanguage }) {
  const pubkey = useAuthStore((s) => s.pubkey)
  const trendingFeedIds = useNostrStore((s) => s.trendingFeedIds)
  const events = useNostrStore((s) => s.events)
  const profiles = useNostrStore((s) => s.profiles)
  const deletedEventIds = useNostrStore((s) => s.deletedEventIds)
  const follows = useNostrStore((s) => s.follows)
  const isEventMuted = useNostrStore((s) => s.isEventMuted)
  const trendingPosts = useMemo(() => {
    const followSet = new Set(follows.map((follow) => follow.toLowerCase()))
    const seenContentAuthors = new Map<string, Set<string>>()
    const authorCounts = new Map<string, number>()
    const selected = []
    for (const id of trendingFeedIds) {
      const event = events[id]
      if (!event || event.kind !== 1 || deletedEventIds[id] || isEventMuted(event) || !isTopLevelNote(event)) continue
      const verdict = evaluateNoteSpam(event, { myPubkey: pubkey, follows: followSet, seenContentAuthors, authorCounts, maxPerAuthor: 1 })
      if (verdict.isSpam) continue
      selected.push(event)
      if (selected.length === 4) break
    }
    return selected
  }, [trendingFeedIds, events, deletedEventIds, isEventMuted, follows, pubkey])
  return (
    <section className="p-4 rounded-2xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-sm flex items-center gap-2"><TrendingUp className="w-4 h-4 text-[var(--postilla-accent)]" />{t(language, 'trending')}</h3>
        <Link to="/" className="text-xs text-[var(--postilla-accent)] hover:underline">{t(language, 'openTrending')}</Link>
      </div>
      {trendingPosts.length > 0 ? <div className="divide-y divide-[var(--postilla-border)]">
        {trendingPosts.map((event) => {
          const author = profiles[event.pubkey]
          return <Link key={event.id} to={`/e/${event.id}`} className="block py-2.5 first:pt-0 last:pb-0 space-y-1 hover:opacity-80">
            <span className="text-xs font-semibold text-[var(--postilla-text)]">{author?.display_name || author?.name || `${event.pubkey.slice(0, 8)}…`}</span>
            <p className="text-xs text-[var(--postilla-secondary)] leading-relaxed line-clamp-3 break-words">{event.content.trim().slice(0, 150)}</p>
          </Link>
        })}
      </div> : <p className="text-xs text-[var(--postilla-secondary)] leading-relaxed">{t(language, 'trendingEmpty')}</p>}
    </section>
  )
}
