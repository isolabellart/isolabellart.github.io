import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Plus, Trash2, X } from 'lucide-react'
import { t } from '../lib/i18n'
import { useSettingsStore } from '../lib/store/useSettingsStore'
import { useStoryStore } from '../lib/store/useStoryStore'
import type { StoryTextBackground, StoryTextFont, StoryTextOverlay } from '../lib/nostr/stories'

interface StoryComposerProps {
  open: boolean
  onClose: () => void
}

export function StoryComposer({ open, onClose }: StoryComposerProps) {
  const language = useSettingsStore((state) => state.language)
  const publishStory = useStoryStore((state) => state.publishStory)
  const fileInput = useRef<HTMLInputElement | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [caption, setCaption] = useState('')
  const [title, setTitle] = useState('')
  const [alt, setAlt] = useState('')
  const [contentWarning, setContentWarning] = useState('')
  const [keep, setKeep] = useState(false)
  const [overlayDraft, setOverlayDraft] = useState('')
  const [overlayFont, setOverlayFont] = useState<StoryTextFont>('bold')
  const [overlayBackground, setOverlayBackground] = useState<StoryTextBackground>('veil')
  const [overlays, setOverlays] = useState<StoryTextOverlay[]>([])
  const [publishing, setPublishing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  useEffect(() => {
    if (!open) {
      setFile(null)
      setCaption('')
      setTitle('')
      setAlt('')
      setContentWarning('')
      setKeep(false)
      setOverlayDraft('')
      setOverlays([])
      setError(null)
      setPublishing(false)
    }
  }, [open])

  if (!open) return null

  const addOverlay = () => {
    const clean = overlayDraft.trim()
    if (!clean || overlays.length >= 8) return
    setOverlays((current) => [...current, {
      text: clean.slice(0, 200),
      x: 0.5,
      y: Math.min(0.82, 0.58 + current.length * 0.06),
      scale: 1,
      rotation: 0,
      color: '#ffffff',
      font: overlayFont,
      background: overlayBackground,
    }])
    setOverlayDraft('')
  }

  const handlePublish = async () => {
    if (!file) {
      setError(t(language, 'storyNoMedia'))
      return
    }
    setError(null)
    setPublishing(true)
    try {
      await publishStory(file, { caption, title, alt, contentWarning, keep, overlays })
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPublishing(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={t(language, 'addStory')}>
      <div className="flex max-h-[94dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--postilla-border-strong)] bg-[var(--postilla-bg)] shadow-2xl">
        <header className="flex items-center justify-between border-b border-[var(--postilla-border)] px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-bold">{t(language, 'addStory')}</h2>
            <p className="text-[11px] text-[var(--postilla-secondary)]">Nostr kind 1418 · 24 hours · Blossom</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 text-[var(--postilla-secondary)] hover:bg-[var(--postilla-inset)]" aria-label={t(language, 'storyClose')}>
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="grid min-h-0 gap-4 overflow-y-auto p-4 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <div className="space-y-3">
            <button type="button" onClick={() => fileInput.current?.click()} className="flex aspect-[9/14] w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-dashed border-[var(--postilla-border-strong)] bg-[var(--postilla-surface)] text-xs text-[var(--postilla-secondary)] hover:border-[var(--postilla-accent)]">
              {previewUrl && file ? (
                file.type.startsWith('video/') ? (
                  <video src={previewUrl} controls playsInline className="h-full w-full object-contain" />
                ) : (
                  <img src={previewUrl} alt={alt || 'Story preview'} className="h-full w-full object-contain" />
                )
              ) : (
                <>
                  <ImagePlus className="h-8 w-8 text-[var(--postilla-accent)]" />
                  <span>{t(language, 'storyPickMedia')}</span>
                </>
              )}
            </button>
            <input ref={fileInput} type="file" accept="image/*,video/*" className="hidden" onChange={(event) => {
              setFile(event.target.files?.[0] ?? null)
              setError(null)
            }} />
            {file && <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--postilla-secondary)]">
              <span className="min-w-0 truncate">{file.name}</span>
              <span className="shrink-0">{(file.size / (1024 * 1024)).toFixed(1)} MB</span>
            </div>}
            <p className="text-[10px] leading-relaxed text-[var(--postilla-secondary)]">Maximum upload size: 10 MB. Image and video files are uploaded to your configured Blossom servers.</p>
          </div>

          <div className="space-y-3">
            <textarea value={caption} onChange={(event) => setCaption(event.target.value)} rows={3} maxLength={2000} placeholder={t(language, 'storyCaptionPlaceholder')} className="w-full resize-y rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-3 py-2 text-xs outline-none focus:border-[var(--postilla-accent)]" />
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={100} placeholder={t(language, 'storyTitlePlaceholder')} className="w-full rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-3 py-2 text-xs outline-none focus:border-[var(--postilla-accent)]" />
            <input value={alt} onChange={(event) => setAlt(event.target.value)} maxLength={300} placeholder={t(language, 'storyAltPlaceholder')} className="w-full rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-3 py-2 text-xs outline-none focus:border-[var(--postilla-accent)]" />
            <input value={contentWarning} onChange={(event) => setContentWarning(event.target.value)} maxLength={120} placeholder={t(language, 'storyContentWarningPlaceholder')} className="w-full rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-3 py-2 text-xs outline-none focus:border-[var(--postilla-accent)]" />

            <div className="space-y-2 rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] p-3">
              <div className="text-xs font-semibold">{t(language, 'storyAddText')}</div>
              <textarea value={overlayDraft} onChange={(event) => setOverlayDraft(event.target.value)} maxLength={200} rows={2} placeholder={t(language, 'storyTextPlaceholder')} className="w-full resize-none rounded-lg border border-[var(--postilla-border)] bg-[var(--postilla-bg)] px-2.5 py-2 text-xs outline-none focus:border-[var(--postilla-accent)]" />
              <div className="grid grid-cols-2 gap-2">
                <select value={overlayFont} onChange={(event) => setOverlayFont(event.target.value as StoryTextFont)} className="min-w-0 rounded-lg border border-[var(--postilla-border)] bg-[var(--postilla-bg)] px-2 py-2 text-xs">
                  <option value="classic">Classic</option>
                  <option value="bold">Bold</option>
                  <option value="serif">Serif</option>
                  <option value="mono">Mono</option>
                  <option value="italic">Italic</option>
                </select>
                <select value={overlayBackground} onChange={(event) => setOverlayBackground(event.target.value as StoryTextBackground)} className="min-w-0 rounded-lg border border-[var(--postilla-border)] bg-[var(--postilla-bg)] px-2 py-2 text-xs">
                  <option value="none">No background</option>
                  <option value="veil">Veil</option>
                  <option value="solid">Solid</option>
                </select>
              </div>
              <button type="button" onClick={addOverlay} disabled={!overlayDraft.trim() || overlays.length >= 8} className="flex w-full items-center justify-center gap-1 rounded-lg border border-[var(--postilla-border-strong)] px-3 py-2 text-xs font-medium text-[var(--postilla-accent)] disabled:opacity-40">
                <Plus className="h-3.5 w-3.5" /> {t(language, 'storyAddText')} ({overlays.length}/8)
              </button>
              {overlays.map((overlay, index) => (
                <div key={index} className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate">{overlay.text}</span>
                  <button type="button" onClick={() => setOverlays((current) => current.filter((_, itemIndex) => itemIndex !== index))} className="shrink-0 rounded p-1 text-[var(--postilla-secondary)] hover:text-red-400" aria-label={t(language, 'storyDelete')}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <label className="flex items-center gap-2 rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-3 py-2 text-xs">
              <input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} className="accent-[var(--postilla-accent)]" />
              {t(language, 'storyKeep')}
            </label>
            {error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/5 p-2 text-xs text-red-300">{error}</p>}
          </div>
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-[var(--postilla-border)] px-4 py-3">
          <button type="button" onClick={onClose} disabled={publishing} className="rounded-xl border border-[var(--postilla-border)] px-3.5 py-2 text-xs text-[var(--postilla-secondary)]">{t(language, 'storyClose')}</button>
          <button type="button" onClick={() => void handlePublish()} disabled={publishing || !file} className="rounded-xl bg-[var(--postilla-accent)] px-4 py-2 text-xs font-semibold text-[#1B1916] disabled:opacity-50">
            {publishing ? t(language, 'storyPublishing') : t(language, 'storyPublish')}
          </button>
        </footer>
      </div>
    </div>
  )
}
