import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import * as nip19 from 'nostr-tools/nip19'
import type { Event } from 'nostr-tools/pure'
import { Loader2, Search, Users } from 'lucide-react'
import { t } from '../lib/i18n'
import { nostrPool } from '../lib/nostr/pool'
import { searchProfiles, type ProfileSearchHit } from '../lib/nostr/profileSearch'
import { useNostrStore } from '../lib/store/useNostrStore'
import { useSettingsStore } from '../lib/store/useSettingsStore'
import { Avatar } from '../components/Avatar'
import { NoteCard } from '../components/NoteCard'

type SearchScope = 'posts' | 'people'

export function SearchPage() {
  const language = useSettingsStore((state) => state.language)
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const ingestEvent = useNostrStore((state) => state.ingestEvent)
  const fetchProfiles = useNostrStore((state) => state.fetchProfiles)
  const isEventMuted = useNostrStore((state) => state.isEventMuted)
  const relayEntries = useSettingsStore((state) => state.relays)
  const searchRelays = useSettingsStore((state) => state.searchRelays)
  const readRelays = useMemo(
    () => relayEntries.filter((relay) => relay.read).map((relay) => relay.url),
    [relayEntries],
  )
  const profileSearchRelays = useMemo(
    () => [...new Set([...searchRelays, ...readRelays])],
    [searchRelays, readRelays],
  )

  const initialQuery = params.get('q') || ''
  const [query, setQuery] = useState(initialQuery)
  const [scope, setScope] = useState<SearchScope>('posts')
  const [results, setResults] = useState<Event[]>([])
  const [people, setPeople] = useState<ProfileSearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)

  const runSearch = async (raw: string, searchScope: SearchScope = scope) => {
    const clean = raw.trim()
    if (!clean) {
      setResults([])
      setPeople([])
      setSearchError(null)
      return
    }

    const lower = clean.toLowerCase()

    // Direct Nostr identifiers always resolve to the relevant resource.
    if (lower.startsWith('npub1') || lower.startsWith('nprofile1')) {
      const decoded = (() => {
        try { return nip19.decode(lower) } catch { return null }
      })()
      if (decoded?.type === 'npub') {
        navigate(`/p/${decoded.data}`)
        return
      }
      if (decoded?.type === 'nprofile') {
        navigate(`/p/${decoded.data.pubkey}`)
        return
      }
    }

    if (lower.startsWith('note1') || lower.startsWith('nevent1')) {
      try {
        const decoded = nip19.decode(lower)
        if (decoded.type === 'note') {
          navigate(`/e/${decoded.data}`)
          return
        }
        if (decoded.type === 'nevent') {
          navigate(`/e/${decoded.data.id}`)
          return
        }
      } catch {
        // Invalid NIP-19 input falls through to a normal search.
      }
    }

    if (/^[0-9a-f]{64}$/i.test(lower)) {
      navigate(`/p/${lower}`)
      return
    }

    setSearching(true)
    setSearchError(null)
    setResults([])
    setPeople([])
    try {
      if (searchScope === 'people') {
        const hits = await searchProfiles(clean, profileSearchRelays)
        setPeople(hits)
        return
      }

      if (lower.startsWith('naddr1')) {
        try {
          const decoded = nip19.decode(lower)
          if (decoded.type === 'naddr') {
            const addressEvents = await nostrPool.query(
              profileSearchRelays,
              { kinds: [decoded.data.kind], authors: [decoded.data.pubkey], '#d': [decoded.data.identifier], limit: 5 },
              5000,
            )
            const safe = addressEvents.filter((event) => !isEventMuted(event))
            for (const event of safe) ingestEvent(event)
            void fetchProfiles(safe.map((event) => event.pubkey))
            setResults(safe)
            return
          }
        } catch {
          // Invalid address: continue with contextual text search.
        }
      }

      const cleanTag = clean.startsWith('#') ? clean.slice(1).toLowerCase() : null
      const filter = cleanTag
        ? { kinds: [1, 20, 21, 22, 30023], '#t': [cleanTag], limit: 50 }
        : { kinds: [1, 20, 21, 22, 30023], search: clean, limit: 40 }

      const targetRelays = cleanTag ? readRelays : profileSearchRelays
      const events = await nostrPool.query(targetRelays, filter, 5000)
      const safe = events.filter((event) => !isEventMuted(event))
      for (const event of safe) ingestEvent(event)
      void fetchProfiles(safe.map((event) => event.pubkey))
      setResults(safe)
    } catch (reason) {
      setSearchError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSearching(false)
    }
  }

  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery)
      void runSearch(initialQuery, scope)
    }
  }, [initialQuery, scope])

  const runFromForm = () => {
    const clean = query.trim()
    if (clean !== initialQuery) {
      setParams(clean ? { q: clean } : {})
      return
    }
    void runSearch(clean, scope)
  }

  const peopleEmpty = !searching && scope === 'people' && people.length === 0 && query.trim().length > 0
  const postsEmpty = !searching && scope === 'posts' && results.length === 0 && query.trim().length > 0

  return (
    <div>
      <div className="sticky top-[52px] md:top-0 z-20 border-b border-[var(--postilla-border)] bg-[var(--postilla-bg)]/90 p-4 backdrop-blur-md">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            runFromForm()
          }}
          className="flex gap-2"
        >
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--postilla-secondary)]" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t(language, 'searchPlaceholder')}
              autoComplete="off"
              className="w-full rounded-xl border border-[var(--postilla-border-strong)] bg-[var(--postilla-surface)] py-2 pl-10 pr-3 text-sm focus:border-[var(--postilla-accent)] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={searching || !query.trim()}
            className="shrink-0 rounded-xl bg-[var(--postilla-accent)] px-4 py-2 text-sm font-semibold text-[#1B1916] hover:bg-[var(--postilla-accent-hover)] disabled:opacity-50"
          >
            {t(language, 'searchGo')}
          </button>
        </form>

        <div className="mt-3 flex gap-2" role="tablist" aria-label="Search type">
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'posts'}
            onClick={() => setScope('posts')}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${scope === 'posts'
              ? 'border-[var(--postilla-accent)] bg-[var(--postilla-accent)]/10 text-[var(--postilla-accent)]'
              : 'border-[var(--postilla-border)] text-[var(--postilla-secondary)] hover:text-[var(--postilla-text)]'}`}
          >
            {t(language, 'searchPosts')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'people'}
            onClick={() => setScope('people')}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${scope === 'people'
              ? 'border-[var(--postilla-accent)] bg-[var(--postilla-accent)]/10 text-[var(--postilla-accent)]'
              : 'border-[var(--postilla-border)] text-[var(--postilla-secondary)] hover:text-[var(--postilla-text)]'}`}
          >
            <Users className="h-3.5 w-3.5" />
            {t(language, 'searchPeople')}
          </button>
        </div>
      </div>

      {searching ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--postilla-accent)]" />
        </div>
      ) : searchError ? (
        <p role="alert" className="m-4 rounded-xl border border-red-500/25 bg-red-500/5 p-3 text-xs text-red-300">{searchError}</p>
      ) : scope === 'people' ? (
        people.length > 0 ? (
          <div className="divide-y divide-[var(--postilla-border)]">
            {people.map((person) => {
              const displayName = person.display_name || person.name || `${person.pubkey.slice(0, 10)}…`
              return (
                <button
                  type="button"
                  key={person.pubkey}
                  onClick={() => navigate(`/p/${person.pubkey}`)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-[var(--postilla-surface)]"
                >
                  <Avatar src={person.picture} pubkey={person.pubkey} name={displayName} size="md" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-[var(--postilla-text)]">{displayName}</span>
                    {person.nip05 && <span className="block truncate text-[11px] text-[var(--postilla-accent)]">{person.nip05}</span>}
                    {person.about && <span className="mt-0.5 block truncate text-xs text-[var(--postilla-secondary)]">{person.about}</span>}
                  </span>
                </button>
              )
            })}
          </div>
        ) : peopleEmpty ? (
          <div className="p-10 text-center text-sm text-[var(--postilla-secondary)]">{t(language, 'searchPeopleEmpty')}</div>
        ) : (
          <div className="p-10 text-center text-sm text-[var(--postilla-secondary)]">{t(language, 'searchPeopleHint')}</div>
        )
      ) : results.length > 0 ? (
        results.map((event) => <NoteCard key={event.id} event={event} />)
      ) : postsEmpty ? (
        <div className="p-10 text-center text-sm text-[var(--postilla-secondary)]">
          Try searching a hashtag like <span className="text-[var(--postilla-accent)]">#nostr</span> or{' '}
          <span className="text-[var(--postilla-accent)]">#bitcoin</span>, or paste any <code>npub1</code> / <code>note1</code>.
        </div>
      ) : (
        <div className="p-10 text-center text-sm text-[var(--postilla-secondary)]">
          {t(language, 'searchPostsHint')}
        </div>
      )}
    </div>
  )
}
