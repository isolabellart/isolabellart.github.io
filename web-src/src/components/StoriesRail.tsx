import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { useAuthStore } from '../lib/store/useAuthStore'
import { useNostrStore } from '../lib/store/useNostrStore'
import { useSettingsStore } from '../lib/store/useSettingsStore'
import { useStoryStore } from '../lib/store/useStoryStore'
import { isStoryExpired, type StoryItem } from '../lib/nostr/stories'
import { t } from '../lib/i18n'
import { Avatar } from './Avatar'
import { StoryComposer } from './StoryComposer'
import { StoryViewer } from './StoryViewer'

interface StoryGroup {
  author: string
  stories: StoryItem[]
  latest: StoryItem
  unseen: boolean
}

export function StoriesRail() {
  const pubkey = useAuthStore((state) => state.pubkey)
  const openAuthModal = useAuthStore((state) => state.openAuthModal)
  const language = useSettingsStore((state) => state.language)
  const profiles = useNostrStore((state) => state.profiles)
  const storyMap = useStoryStore((state) => state.stories)
  const seenByAccount = useStoryStore((state) => state.seenByAccount)
  const [composerOpen, setComposerOpen] = useState(false)
  const [activeGroup, setActiveGroup] = useState<StoryGroup | null>(null)

  const groups = useMemo(() => {
    const currentUser = pubkey?.toLowerCase()
    const seen = new Set(currentUser ? (seenByAccount[currentUser] ?? []) : [])
    const byAuthor = new Map<string, StoryItem[]>()
    for (const story of Object.values(storyMap)) {
      if (isStoryExpired(story)) continue
      const group = byAuthor.get(story.author) ?? []
      group.push(story)
      byAuthor.set(story.author, group)
    }
    const result: StoryGroup[] = []
    for (const [author, authorStories] of byAuthor) {
      authorStories.sort((a, b) => a.createdAt - b.createdAt)
      const latest = authorStories[authorStories.length - 1]
      result.push({
        author,
        stories: authorStories,
        latest,
        unseen: authorStories.some((story) => !seen.has(story.id)),
      })
    }
    return result.sort((a, b) => {
      if (a.author === currentUser) return -1
      if (b.author === currentUser) return 1
      if (a.unseen !== b.unseen) return a.unseen ? -1 : 1
      return b.latest.createdAt - a.latest.createdAt
    })
  }, [storyMap, seenByAccount, pubkey])

  if (!pubkey) return null

  const ownStories = groups.find((group) => group.author === pubkey?.toLowerCase())
  const ownProfile = pubkey ? profiles[pubkey] : undefined
  const ownName = ownProfile?.display_name || ownProfile?.name || t(language, 'yourStory')

  return (
    <>
      <section className="border-b border-[var(--postilla-border)] bg-[var(--postilla-surface)]/45 px-3 py-3">
        <div className="flex items-start gap-3 overflow-x-auto">
          <div className="flex w-[68px] shrink-0 flex-col items-center gap-1">
            <div className="relative">
              <button
                type="button"
                onClick={() => ownStories ? setActiveGroup(ownStories) : (pubkey ? setComposerOpen(true) : openAuthModal())}
                className="rounded-full p-[3px] border-2 border-dashed border-[var(--postilla-accent)]/65"
                aria-label={t(language, 'yourStory')}
              >
                <Avatar src={ownProfile?.picture} pubkey={pubkey || '0'.repeat(64)} name={ownName} size="lg" />
              </button>
              <button
                type="button"
                onClick={() => pubkey ? setComposerOpen(true) : openAuthModal()}
                className="absolute -bottom-0.5 -right-0.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--postilla-bg)] bg-[var(--postilla-accent)] text-[#1B1916]"
                aria-label={t(language, 'addStory')}
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
            <span className="w-full truncate text-center text-[10px] text-[var(--postilla-secondary)]">{t(language, 'yourStory')}</span>
          </div>

          {groups.filter((group) => group.author !== pubkey?.toLowerCase()).map((group) => {
            const profile = profiles[group.author]
            const name = profile?.display_name || profile?.name || `${group.author.slice(0, 8)}…`
            return (
              <button
                type="button"
                key={group.author}
                onClick={() => setActiveGroup(group)}
                className="flex w-[68px] shrink-0 flex-col items-center gap-1"
                aria-label={`${name} — ${t(language, 'stories')}`}
              >
                <span className={`rounded-full p-[3px] border-2 ${group.unseen ? 'border-[var(--postilla-accent)]' : 'border-[var(--postilla-border-strong)]'}`}>
                  <Avatar src={profile?.picture} pubkey={group.author} name={name} size="lg" />
                </span>
                <span className={`w-full truncate text-center text-[10px] ${group.unseen ? 'font-semibold text-[var(--postilla-text)]' : 'text-[var(--postilla-secondary)]'}`}>{name}</span>
              </button>
            )
          })}

          {groups.length === 0 && (
            <p className="self-center py-4 text-xs text-[var(--postilla-secondary)]">{t(language, 'storyLoading')}</p>
          )}
        </div>
      </section>

      <StoryComposer open={composerOpen} onClose={() => setComposerOpen(false)} />
      {activeGroup && (
        <StoryViewer
          key={activeGroup.author}
          stories={activeGroup.stories}
          onClose={() => setActiveGroup(null)}
        />
      )}
    </>
  )
}
