import { useRef, useState } from 'react'
import type { Event } from 'nostr-tools/pure'
import { ImagePlus, Send, Cpu, X, FileText, Loader2 } from 'lucide-react'
import { buildImetaTag, uploadToBlossom, type BlossomUploadResult } from '../lib/nostr/blossom'
import { useAuthStore } from '../lib/store/useAuthStore'
import { useNostrStore } from '../lib/store/useNostrStore'
import { useSettingsStore } from '../lib/store/useSettingsStore'
import { Avatar } from './Avatar'
import { useMentionInput } from '../hooks/useMentionInput'
import { MentionAutocomplete } from './MentionAutocomplete'
import { t } from '../lib/i18n'

interface UploadedDraft {
  upload: BlossomUploadResult
  alt: string
}

interface ComposerProps {
  replyTo?: Event
  placeholder?: string
  onPublished?: (ev: Event) => void
  compact?: boolean
}

export function Composer({
  replyTo,
  placeholder,
  onPublished,
  compact = false,
}: ComposerProps) {
  const signer = useAuthStore((s) => s.signer)
  const pubkey = useAuthStore((s) => s.pubkey)
  const openAuthModal = useAuthStore((s) => s.openAuthModal)
  const profile = useNostrStore((s) => (pubkey ? s.profiles[pubkey] : undefined))
  const publishNote = useNostrStore((s) => s.publishNote)
  const notePowEnabled = useSettingsStore((s) => s.notePowEnabled)
  const notePowBits = useSettingsStore((s) => s.notePowBits)
  const blossomServers = useSettingsStore((s) => s.blossomServers)
  const language = useSettingsStore((s) => s.language)

  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<UploadedDraft[]>([])
  const [editingAltIdx, setEditingAltIdx] = useState<number | null>(null)
  const [uploading, setUploading] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mention = useMentionInput({
    value: text,
    onChange: setText,
    inputRef: textareaRef,
    excludePubkey: pubkey ?? undefined,
  })

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    if (!signer?.canSign) {
      openAuthModal()
      return
    }
    setError(null)
    setUploading(true)
    try {
      for (const file of Array.from(files)) {
        const res = await uploadToBlossom(
          file,
          file.type || 'application/octet-stream',
          signer,
          blossomServers,
        )
        setAttachments((prev) => [...prev, { upload: res, alt: '' }])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const handlePublish = async () => {
    if (!signer?.canSign) {
      openAuthModal()
      return
    }
    const cleanText = text.trim()
    if (!cleanText && attachments.length === 0) return

    setError(null)
    setPublishing(true)
    try {
      const mediaUrls = attachments.map((a) => a.upload.url).join('\n')
      const fullContent = [cleanText, mediaUrls].filter(Boolean).join('\n\n')
      const imetaTags = attachments.map((a) => buildImetaTag(a.upload, a.alt))

      const published = await publishNote({
        content: fullContent,
        extraTags: imetaTags,
        replyTo,
      })
      setText('')
      setAttachments([])
      onPublished?.(published)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPublishing(false)
    }
  }

  if (!signer?.canSign) {
    return (
      <div className="border-b border-[#22242e] p-4 flex items-center justify-between gap-3 bg-[var(--postilla-surface)]">
        <p className="text-sm text-[var(--postilla-secondary)]">
          {signer
            ? 'Watch-only mode active. Sign in with NIP-07, Bunker, or your key to post.'
            : 'Browsing Postilla read-only. Sign in to post, like, or upload media.'}
        </p>
        <button
          onClick={openAuthModal}
          className="px-4 py-2 rounded-xl bg-[var(--postilla-accent)] hover:bg-[var(--postilla-accent-hover)] text-sm font-semibold shrink-0 cursor-pointer"
        >
          Sign in
        </button>
      </div>
    )
  }

  return (
    <div
      className={`border-b border-[#22242e] ${compact ? 'p-3' : 'p-4'} bg-[var(--postilla-surface)]/60`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        void handleFiles(e.dataTransfer.files)
      }}
    >
      <div className="flex gap-3">
        <Avatar
          src={profile?.picture}
          pubkey={pubkey || ''}
          name={profile?.display_name || profile?.name}
          size={compact ? 'sm' : 'md'}
        />
        <div className="flex-1 min-w-0">
          <div className="relative">
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(event) => {
                const next = event.target.value
                setText(next)
                mention.syncFromText(next, event.target.selectionStart ?? next.length)
              }}
              onKeyDown={(event) => { mention.handleKeyDown(event) }}
              onKeyUp={(event) => mention.syncFromElement(event.currentTarget, text)}
              onClick={(event) => mention.syncFromElement(event.currentTarget, text)}
              rows={compact ? 2 : 3}
              placeholder={placeholder ?? t(language, 'composerPlaceholder')}
              className="w-full bg-transparent resize-none text-[15px] leading-relaxed text-[var(--postilla-text)] placeholder-[#6c6a63] focus:outline-none"
            />
            <MentionAutocomplete
              isOpen={mention.isOpen}
              query={mention.query}
              results={mention.results}
              activeIndex={mention.activeIndex}
              onSelect={mention.selectCandidate}
              onHoverIndex={mention.setActiveIndex}
            />
          </div>

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-2">
              {attachments.map((att, idx) => (
                <div
                  key={att.upload.url}
                  className="relative group rounded-xl overflow-hidden border border-[var(--postilla-border-strong)] bg-[var(--postilla-bg)]"
                >
                  {att.upload.type.startsWith('image/') ? (
                    <img
                      src={att.upload.url}
                      alt={att.alt || 'Upload preview'}
                      className="w-24 h-24 object-cover"
                    />
                  ) : (
                    <div className="w-24 h-24 flex items-center justify-center text-xs text-[var(--postilla-secondary)] p-2 text-center">
                      {att.upload.type}
                    </div>
                  )}
                  <button
                    onClick={() => setAttachments((p) => p.filter((_, i) => i !== idx))}
                    className="absolute top-1 right-1 p-1 rounded-full bg-black/75 text-white hover:bg-red-600 cursor-pointer"
                    aria-label={t(language, 'removeMember')}
                  >
                    <X className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => setEditingAltIdx(idx)}
                    className={`absolute bottom-1 left-1 px-1.5 py-0.5 rounded text-[10px] font-semibold flex items-center gap-0.5 cursor-pointer ${
                      att.alt
                        ? 'bg-emerald-600/90 text-white'
                        : 'bg-black/75 text-[var(--postilla-secondary)] hover:bg-[var(--postilla-accent)]'
                    }`}
                  >
                    <FileText className="w-2.5 h-2.5" />
                    {att.alt ? 'ALT ✓' : '+ ALT'}
                  </button>
                </div>
              ))}
            </div>
          )}

          {editingAltIdx !== null && attachments[editingAltIdx] && (
            <div className="mt-2 p-2.5 rounded-xl bg-[var(--postilla-bg)] border border-[var(--postilla-border-strong)] flex items-center gap-2">
              <input
                type="text"
                value={attachments[editingAltIdx].alt}
                onChange={(e) => {
                  const val = e.target.value
                  setAttachments((prev) =>
                    prev.map((a, i) => (i === editingAltIdx ? { ...a, alt: val } : a)),
                  )
                }}
                placeholder={t(language, 'accessibleAlt')}
                className="flex-1 bg-transparent text-xs text-white focus:outline-none"
                autoFocus
              />
              <button
                onClick={() => setEditingAltIdx(null)}
                className="px-2.5 py-1 rounded-lg bg-[var(--postilla-accent)] text-xs font-medium cursor-pointer"
              >
                Save
              </button>
            </div>
          )}

          {error && (
            <p className="mt-2 text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-2.5 py-1.5">
              {error}
            </p>
          )}

          <div className="flex items-center justify-between mt-3 pt-2.5 border-t border-[#1f212b]">
            <div className="flex items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept="image/*,video/*,audio/*"
                multiple
                className="hidden"
                onChange={(e) => void handleFiles(e.target.files)}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileRef.current?.click()}
                className="p-2 rounded-lg text-[var(--postilla-secondary)] hover:text-[var(--postilla-accent)] hover:bg-white/5 transition flex items-center gap-1.5 text-xs cursor-pointer"
                title={t(language, 'upload')}
              >
                {uploading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--postilla-accent)]" />
                ) : (
                  <ImagePlus className="w-4 h-4" />
                )}
                <span className="hidden sm:inline">{uploading ? t(language, 'uploading') : t(language, 'upload')}</span>
              </button>

              {notePowEnabled && (
                <span
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--postilla-accent)]/90 bg-[var(--postilla-accent)]/10 border border-[var(--postilla-accent)]/20 px-2 py-0.5 rounded-full"
                  title="NIP-13 anti-spam proof-of-work mined automatically in a background Web Worker"
                >
                  <Cpu className="w-3 h-3" />
                  PoW {notePowBits}b
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={publishing || uploading || (!text.trim() && attachments.length === 0)}
              onClick={() => void handlePublish()}
              className="px-4 py-1.5 rounded-xl bg-[var(--postilla-accent)] hover:bg-[var(--postilla-accent-hover)] disabled:opacity-40 text-sm font-semibold flex items-center gap-1.5 transition cursor-pointer"
            >
              {publishing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              {publishing ? t(language, 'publishing') : replyTo ? t(language, 'reply') : t(language, 'publish')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
