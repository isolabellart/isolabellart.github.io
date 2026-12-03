import { useEffect, useMemo } from 'react'
import { Bookmark } from 'lucide-react'
import { t } from '../lib/i18n'
import { nostrPool } from '../lib/nostr/pool'
import { useNostrStore } from '../lib/store/useNostrStore'
import { useSettingsStore } from '../lib/store/useSettingsStore'
import { NoteCard } from '../components/NoteCard'

export function BookmarksPage() {
  const language = useSettingsStore((s) => s.language)
  const bookmarks = useNostrStore((s) => s.bookmarks)
  const events = useNostrStore((s) => s.events)
  const ingestEvent = useNostrStore((s) => s.ingestEvent)
  const fetchProfiles = useNostrStore((s) => s.fetchProfiles)
  const relays = useSettingsStore((s) => s.relays)
  const readRelays = useMemo(
    () => relays.filter((r) => r.read).map((r) => r.url),
    [relays],
  )

  useEffect(() => {
    const missing = bookmarks.filter((id) => !events[id])
    if (missing.length === 0) return
    void nostrPool.query(readRelays, { ids: missing.slice(0, 60) }, 4000).then((evs) => {
      for (const e of evs) ingestEvent(e)
      void fetchProfiles(evs.map((e) => e.pubkey))
    })
  }, [bookmarks])

  return (
    <div>
      <div className="sticky top-[52px] md:top-0 z-20 bg-[var(--postilla-bg)]/90 backdrop-blur-md border-b border-[var(--postilla-border)] px-4 py-3.5 flex items-center gap-2">
        <Bookmark className="w-4 h-4 text-[var(--postilla-accent)]" />
        <h1 className="font-bold text-base">{t(language, 'bookmarks')} ({bookmarks.length})</h1>
      </div>

      {bookmarks.length === 0 ? (
        <div className="p-12 text-center text-sm text-[var(--postilla-secondary)]">
          {t(language, 'bookmarksHint')}
        </div>
      ) : (
        bookmarks.map((id) => {
          const ev = events[id]
          return ev ? <NoteCard key={id} event={ev} /> : null
        })
      )}
    </div>
  )
}
