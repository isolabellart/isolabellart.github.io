import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { searchProfiles, type ProfileSearchHit } from '../lib/nostr/profileSearch'
import {
  applyMentionInsertion, detectMentionTrigger, rankMentionCandidates,
  type MentionCandidate, type MentionTrigger,
} from '../lib/nostr/mentions'
import { useNostrStore } from '../lib/store/useNostrStore'
import { useSettingsStore } from '../lib/store/useSettingsStore'

interface UseMentionInputOptions {
  value: string
  onChange: (value: string) => void
  inputRef: RefObject<HTMLTextAreaElement | null>
  excludePubkey?: string
  maxSuggestions?: number
}

export function useMentionInput({
  value, onChange, inputRef, excludePubkey, maxSuggestions = 8,
}: UseMentionInputOptions) {
  const profiles = useNostrStore((state) => state.profiles)
  const follows = useNostrStore((state) => state.follows)
  const relayEntries = useSettingsStore((state) => state.relays)
  const searchRelays = useSettingsStore((state) => state.searchRelays)
  const readRelays = useMemo(() => relayEntries.filter((relay) => relay.read).map((relay) => relay.url), [relayEntries])
  const relayHints = useMemo(() => readRelays.slice(0, 2), [readRelays])
  const searchTargets = useMemo(() => [...new Set([...searchRelays, ...readRelays])], [searchRelays, readRelays])

  const [trigger, setTrigger] = useState<MentionTrigger | null>(null)
  const [remoteHits, setRemoteHits] = useState<ProfileSearchHit[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const dismissedStart = useRef<number | null>(null)

  useEffect(() => {
    const query = trigger?.query.trim() ?? ''
    if (!trigger || query.length < 2) {
      setRemoteHits([])
      return
    }
    let cancelled = false
    const timeout = window.setTimeout(() => {
      void searchProfiles(query, searchTargets).then((hits) => {
        if (!cancelled) setRemoteHits(hits)
      }).catch(() => {
        if (!cancelled) setRemoteHits([])
      })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [trigger?.query, searchTargets])

  const results = useMemo(() => {
    if (!trigger) return []
    return rankMentionCandidates({
      query: trigger.query, profiles, follows, extraHits: remoteHits,
      excludePubkey, limit: maxSuggestions,
    })
  }, [trigger, profiles, follows, remoteHits, excludePubkey, maxSuggestions])

  const isOpen = Boolean(trigger && results.length > 0)

  useEffect(() => { setActiveIndex(0) }, [trigger?.query])
  useEffect(() => {
    if (!value) {
      dismissedStart.current = null
      setTrigger(null)
      setRemoteHits([])
    }
  }, [value])

  const syncFromText = useCallback((nextText: string, cursorPosition: number) => {
    const found = detectMentionTrigger(nextText, cursorPosition)
    if (!found) {
      dismissedStart.current = null
      setTrigger(null)
      return
    }
    if (dismissedStart.current === found.startIndex) {
      setTrigger(null)
      return
    }
    dismissedStart.current = null
    setTrigger(found)
  }, [])

  const syncFromElement = useCallback((element: HTMLTextAreaElement | null, currentValue: string) => {
    if (!element) return
    syncFromText(currentValue, element.selectionStart ?? currentValue.length)
  }, [syncFromText])

  const selectCandidate = useCallback((candidate: MentionCandidate) => {
    if (!trigger) return
    const inserted = applyMentionInsertion(value, trigger.startIndex, trigger.endIndex, candidate.pubkey, relayHints)
    onChange(inserted.text)
    setTrigger(null)
    dismissedStart.current = null
    window.requestAnimationFrame(() => {
      const element = inputRef.current
      if (!element) return
      element.focus()
      element.setSelectionRange(inserted.cursorPosition, inserted.cursorPosition)
    })
  }, [trigger, value, relayHints, onChange, inputRef])

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!isOpen) {
      if (event.key === 'Escape' && trigger) setTrigger(null)
      return false
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((index) => (index + 1) % results.length)
      return true
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => (index - 1 + results.length) % results.length)
      return true
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      const candidate = results[activeIndex]
      if (candidate) selectCandidate(candidate)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      dismissedStart.current = trigger?.startIndex ?? null
      setTrigger(null)
      return true
    }
    return false
  }, [isOpen, trigger, results, activeIndex, selectCandidate])

  return { isOpen, query: trigger?.query ?? '', results, activeIndex, setActiveIndex, selectCandidate, syncFromText, syncFromElement, handleKeyDown }
}