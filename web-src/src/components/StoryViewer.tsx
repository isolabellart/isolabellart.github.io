import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, Eye, Link2, Send, Trash2, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Avatar } from './Avatar'
import { t } from '../lib/i18n'
import { isStoryExpired, type StoryItem } from '../lib/nostr/stories'
import { useAuthStore } from '../lib/store/useAuthStore'
import { useNostrStore } from '../lib/store/useNostrStore'
import { useSettingsStore } from '../lib/store/useSettingsStore'
import { useStoryStore } from '../lib/store/useStoryStore'

const PHOTO_DURATION_MS = 6000

interface StoryViewerProps {
  stories: StoryItem[]
  onClose: () => void
}

export function StoryViewer({ stories, onClose }: StoryViewerProps) {
  const navigate = useNavigate()
  const language = useSettingsStore((state) => state.language)
  const pubkey = useAuthStore((state) => state.pubkey)
  const profiles = useNostrStore((state) => state.profiles)
  const markSeen = useStoryStore((state) => state.markSeen)
  const sendViewReceipt = useStoryStore((state) => state.sendViewReceipt)
  const sendStoryReply = useStoryStore((state) => state.sendStoryReply)
  const deleteStory = useStoryStore((state) => state.deleteStory)
  const viewersByStory = useStoryStore((state) => state.viewersByStory)

  const [index, setIndex] = useState(Math.max(0, stories.findIndex((story) => !isStoryExpired(story))))
  const [progress, setProgress] = useState(0)
  const progressRef = useRef(0)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const holdTimer = useRef<number | null>(null)
  const reportedIds = useRef(new Set<string>())
  const [held, setHeld] = useState(false)
  const [pageVisible, setPageVisible] = useState(true)
  const [mediaReady, setMediaReady] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const [reply, setReply] = useState('')
  const [replyFocused, setReplyFocused] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState(false)

  const story = stories[index]
  const profile = story ? profiles[story.author] : undefined
  const authorName = profile?.display_name || profile?.name || story?.author.slice(0, 12) || ''
  const isOwn = Boolean(story && pubkey?.toLowerCase() === story.author)
  const isVideo = Boolean(story?.media.mimeType?.startsWith('video/') || /\.(mp4|mov|webm|m4v|mkv)(?:[?#]|$)/i.test(story?.media.url ?? ''))
  const paused = held || !pageVisible || !revealed || replyFocused || Boolean(reply.trim()) || sending || deleteConfirm

  const clearHold = () => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current)
      holdTimer.current = null
    }
    setHeld(false)
  }

  const advance = useCallback(() => {
    const next = index + 1
    if (next >= stories.length) onClose()
    else setIndex(next)
  }, [index, stories.length, onClose])

  const goBack = () => {
    if (index > 0) setIndex(index - 1)
    else onClose()
  }

  useEffect(() => {
    setMediaReady(false)
    setProgress(0)
    progressRef.current = 0
    setReply('')
    setReplyFocused(false)
    setError(null)
    setDeleteConfirm(false)
    setRevealed(!story?.contentWarning)
    clearHold()
  }, [story?.id])

  useEffect(() => {
    const updateVisibility = () => setPageVisible(!document.hidden)
    document.addEventListener('visibilitychange', updateVisibility)
    updateVisibility()
    return () => document.removeEventListener('visibilitychange', updateVisibility)
  }, [])

  useEffect(() => {
    if (!story || isVideo || !mediaReady || paused) return
    const startedAt = Date.now() - progressRef.current * PHOTO_DURATION_MS
    const timer = window.setInterval(() => {
      const next = Math.min(1, (Date.now() - startedAt) / PHOTO_DURATION_MS)
      progressRef.current = next
      setProgress(next)
      if (next >= 1) advance()
    }, 80)
    return () => window.clearInterval(timer)
  }, [story?.id, isVideo, mediaReady, paused, advance])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !isVideo) return
    if (paused) video.pause()
    else void video.play().catch(() => {
      // Autoplay may be blocked; the user can start playback using the video surface.
    })
  }, [paused, isVideo, story?.id, mediaReady])

  useEffect(() => {
    if (!story || !mediaReady || !revealed || paused || reportedIds.current.has(story.id)) return
    const timer = window.setTimeout(() => {
      if (document.hidden || reportedIds.current.has(story.id)) return
      reportedIds.current.add(story.id)
      if (pubkey) markSeen(pubkey, story.id)
      void sendViewReceipt(story).catch(() => {
        // View receipts are optional; a relay failure must not interrupt viewing.
      })
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [story?.id, mediaReady, revealed, paused, pubkey, markSeen, sendViewReceipt])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      if (event.key === 'ArrowRight' && !paused) advance()
      if (event.key === 'ArrowLeft' && !paused) goBack()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, advance, paused, index])

  if (!story || isStoryExpired(story)) {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/95 p-4">
        <p className="text-sm text-white">This Story is no longer available.</p>
        <button type="button" onClick={onClose} className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white" aria-label={t(language, 'storyClose')}><X className="h-5 w-5" /></button>
      </div>
    )
  }

  const storyViews = viewersByStory[story.id] ?? {}
  const progressPercent = (progress * 100).toFixed(2)

  const handleReply = async (event: FormEvent) => {
    event.preventDefault()
    if (!reply.trim() || sending) return
    setSending(true)
    setError(null)
    try {
      await sendStoryReply(story, reply)
      setReply('')
      setReplyFocused(false)
      const active = document.activeElement
      if (active instanceof HTMLElement) active.blur()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSending(false)
    }
  }

  const handleDelete = async () => {
    try {
      await deleteStory(story)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      setDeleteConfirm(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/95 p-2 sm:p-4" role="dialog" aria-modal="true" aria-label={t(language, 'stories')}>
      <div className="relative flex h-[min(94dvh,900px)] w-full max-w-[500px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#11100e] shadow-2xl">
        <div className="absolute inset-x-0 top-0 z-30 flex gap-1 px-3 pt-3">
          {stories.map((item, itemIndex) => (
            <div key={item.id} className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
              <div className="h-full bg-white transition-none" style={{ width: itemIndex < index ? '100%' : itemIndex === index ? `${progressPercent}%` : '0%' }} />
            </div>
          ))}
        </div>

        <header className="absolute inset-x-0 top-5 z-30 flex items-center justify-between gap-3 px-3 py-2 text-white">
          <div className="flex min-w-0 items-center gap-2">
            <Avatar src={profile?.picture} pubkey={story.author} name={authorName} size="sm" />
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold">{authorName}</div>
              <div className="text-[10px] text-white/65">{new Date(story.createdAt * 1000).toLocaleString()}</div>
            </div>
            {isOwn && <span className="rounded-full bg-white/15 px-2 py-0.5 text-[9px]">You</span>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {isOwn && (
              <button type="button" onClick={() => setDeleteConfirm(true)} className="rounded-full bg-black/35 p-2 text-white/80 hover:text-red-300" aria-label={t(language, 'storyDelete')}>
                <Trash2 className="h-4 w-4" />
              </button>
            )}
            <button type="button" onClick={onClose} className="rounded-full bg-black/35 p-2 text-white" aria-label={t(language, 'storyClose')}>
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black"
          onPointerDown={(event) => {
            if ((event.target as HTMLElement).closest('button,input,textarea,video')) return
            holdTimer.current = window.setTimeout(() => setHeld(true), 180)
          }}
          onPointerUp={clearHold}
          onPointerCancel={clearHold}
          onPointerLeave={clearHold}
        >
          {story.contentWarning && !revealed ? (
            <div className="z-20 mx-8 max-w-sm rounded-2xl border border-white/15 bg-black/65 p-5 text-center text-white">
              <p className="mb-3 text-sm font-semibold">{story.contentWarning}</p>
              <button type="button" onClick={() => setRevealed(true)} className="rounded-xl bg-[var(--postilla-accent)] px-4 py-2 text-xs font-semibold text-[#1B1916]">{t(language, 'storyRevealSensitive')}</button>
            </div>
          ) : isVideo ? (
            <video
              ref={videoRef}
              src={story.media.url}
              poster={story.media.previewUrl}
              controls
              playsInline
              onLoadedData={() => setMediaReady(true)}
              onTimeUpdate={(event) => {
                const video = event.currentTarget
                if (video.duration > 0) {
                  const value = video.currentTime / video.duration
                  progressRef.current = value
                  setProgress(value)
                }
              }}
              onEnded={advance}
              className="max-h-full max-w-full object-contain"
            />
          ) : (
            <img
              src={story.media.url}
              alt={story.media.alt || story.caption || t(language, 'stories')}
              onLoad={() => setMediaReady(true)}
              onError={() => setError('Story media could not be loaded.')}
              className="max-h-full max-w-full select-none object-contain"
              draggable={false}
            />
          )}

          {revealed && story.overlays.length > 0 && (
            <div className="pointer-events-none absolute inset-0">
              {story.overlays.map((overlay, overlayIndex) => (
                <div
                  key={overlayIndex}
                  className={`absolute max-w-[90%] -translate-x-1/2 -translate-y-1/2 whitespace-pre-wrap break-words px-2 py-1 text-center ${overlay.background === 'solid' ? 'rounded-lg bg-black' : overlay.background === 'veil' ? 'rounded-lg bg-black/45 shadow-sm' : ''} ${overlay.font === 'bold' ? 'font-bold' : overlay.font === 'italic' ? 'italic' : overlay.font === 'serif' ? 'font-serif' : overlay.font === 'mono' ? 'font-mono' : ''}`}
                  style={{
                    left: `${overlay.x * 100}%`,
                    top: `${overlay.y * 100}%`,
                    color: overlay.color,
                    fontSize: `${Math.max(12, Math.min(54, 22 * overlay.scale))}px`,
                    transform: `translate(-50%, -50%) rotate(${overlay.rotation}rad)`,
                  }}
                >{overlay.text}</div>
              ))}
            </div>
          )}

          <button type="button" onClick={goBack} className="absolute inset-y-0 left-0 z-20 w-[23%] cursor-w-resize" aria-label={t(language, 'storyClose')} />
          <button type="button" onClick={advance} className="absolute inset-y-0 right-0 z-20 w-[23%] cursor-e-resize" aria-label={t(language, 'storyNext')} />

          {story.title && <div className="pointer-events-none absolute inset-x-4 bottom-24 z-10 text-center text-base font-semibold text-white drop-shadow-lg">{story.title}</div>}
          {story.caption && <div className="pointer-events-none absolute inset-x-4 bottom-16 z-10 max-h-20 overflow-hidden text-center text-sm text-white drop-shadow-lg">{story.caption}</div>}
        </div>

        {story.link && (
          <button type="button" onClick={() => { onClose(); navigate(`/e/${story.link?.eventId}`) }} className="flex items-center justify-center gap-2 border-t border-white/10 bg-[#191714] px-3 py-2 text-xs text-white">
            <Link2 className="h-3.5 w-3.5 text-[var(--postilla-accent)]" /> View linked post
          </button>
        )}

        <footer className="border-t border-white/10 bg-[#151310] px-3 py-3 text-white">
          {isOwn ? (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-white/75"><Eye className="h-4 w-4 text-[var(--postilla-accent)]" /> {Object.keys(storyViews).length} {t(language, 'storyViews')}</div>
              {deleteConfirm ? (
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setDeleteConfirm(false)} className="rounded-lg border border-white/20 px-3 py-1.5 text-[11px]">{t(language, 'storyClose')}</button>
                  <button type="button" onClick={() => void handleDelete()} className="rounded-lg bg-red-600 px-3 py-1.5 text-[11px] font-semibold">{t(language, 'storyDelete')}</button>
                </div>
              ) : null}
            </div>
          ) : (
            <form onSubmit={handleReply} className="flex items-center gap-2">
              <input
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                onFocus={() => setReplyFocused(true)}
                onBlur={() => setReplyFocused(false)}
                placeholder={t(language, 'storyReplyPlaceholder')}
                maxLength={1000}
                className="min-w-0 flex-1 rounded-full border border-white/20 bg-white/10 px-4 py-2.5 text-xs text-white outline-none placeholder:text-white/55 focus:border-[var(--postilla-accent)]"
              />
              <button type="submit" disabled={!reply.trim() || sending} className="rounded-full bg-[var(--postilla-accent)] p-2.5 text-[#1B1916] disabled:opacity-40" aria-label={t(language, 'storySendReply')}>
                {sending ? <span className="block h-4 w-4 animate-spin rounded-full border-2 border-[#1B1916]/30 border-t-[#1B1916]" /> : <Send className="h-4 w-4" />}
              </button>
            </form>
          )}
          {error && <p role="status" className="mt-2 text-[11px] text-red-300">{error}</p>}
        </footer>

        <button type="button" onClick={goBack} className="absolute left-3 top-1/2 z-40 -translate-y-1/2 rounded-full bg-black/35 p-2 text-white/80" aria-label={t(language, 'storyPrevious')}><ArrowLeft className="h-4 w-4" /></button>
        <button type="button" onClick={advance} className="absolute right-3 top-1/2 z-40 -translate-y-1/2 rounded-full bg-black/35 p-2 text-white/80" aria-label={t(language, 'storyNext')}><ArrowRight className="h-4 w-4" /></button>
      </div>
    </div>
  )
}
