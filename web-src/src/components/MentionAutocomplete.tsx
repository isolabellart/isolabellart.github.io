import { useEffect, useRef } from 'react'
import type { MentionCandidate } from '../lib/nostr/mentions'
import { Avatar } from './Avatar'
import { t } from '../lib/i18n'
import { useSettingsStore } from '../lib/store/useSettingsStore'

interface MentionAutocompleteProps {
  isOpen: boolean
  query: string
  results: readonly MentionCandidate[]
  activeIndex: number
  onSelect: (candidate: MentionCandidate) => void
  onHoverIndex: (index: number) => void
}

export function MentionAutocomplete({
  isOpen, query, results, activeIndex, onSelect, onHoverIndex,
}: MentionAutocompleteProps) {
  const language = useSettingsStore((state) => state.language)
  const listRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!isOpen || !listRef.current) return
    listRef.current.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, isOpen])
  if (!isOpen || results.length === 0) return null

  return (
    <div className="absolute bottom-full left-0 z-50 mb-2 w-80 max-w-[92vw] overflow-hidden rounded-xl border border-[var(--postilla-border-strong)] bg-[var(--postilla-surface)] shadow-2xl">
      <div className="flex items-center justify-between border-b border-[var(--postilla-border)] px-3 py-2 text-[10px] text-[var(--postilla-secondary)]">
        <span className="font-mono">@{query || 'mention'}</span>
        <span>{t(language, 'mentionKeyboardHint')}</span>
      </div>
      <div ref={listRef} role="listbox" aria-label={t(language, 'mentionMatching') + ' @' + query} className="max-h-60 overflow-y-auto p-1">
        {results.map((candidate, index) => (
          <button
            type="button"
            key={candidate.pubkey}
            role="option"
            aria-selected={index === activeIndex}
            onMouseEnter={() => onHoverIndex(index)}
            onMouseDown={(event) => { event.preventDefault(); onSelect(candidate) }}
            className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left transition ${index === activeIndex ? 'bg-[var(--postilla-accent)]/10' : 'hover:bg-[var(--postilla-inset)]'}`}
          >
            <Avatar src={candidate.picture} pubkey={candidate.pubkey} name={candidate.displayName} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-semibold text-[var(--postilla-text)]">{candidate.displayName}</span>
              {candidate.nip05 && <span className="block truncate text-[10px] text-[var(--postilla-secondary)]">{candidate.nip05}</span>}
            </span>
            {candidate.badge === 'Following' && <span className="rounded bg-[var(--postilla-inset)] px-1.5 py-0.5 text-[9px] text-[var(--postilla-secondary)]">{t(language, 'mentionFollowing')}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}