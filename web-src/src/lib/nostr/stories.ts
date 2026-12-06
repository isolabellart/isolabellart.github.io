import type { Event } from 'nostr-tools/pure'
import { isValidHex64, sanitizePublicHttpsUrl } from '../sanitize'

export const KIND_STORY_VIEW_RECEIPT = 1417
export const KIND_STORY = 1418
export const KIND_LEGACY_PHOTO_STORY = 20
export const KIND_LEGACY_VIDEO_STORY = 22
export const STORY_READ_KINDS = [KIND_STORY, KIND_LEGACY_PHOTO_STORY, KIND_LEGACY_VIDEO_STORY] as const
export const STORY_WINDOW_SECONDS = 86_400
export const STORY_CLOCK_SKEW_SECONDS = 600
export const STORY_MAX_TEXT_OVERLAYS = 8
export const STORY_MAX_TEXT_LENGTH = 200
export const STORY_MAX_RECEIPT_IDS = 30

const STORY_LABEL_NAMESPACE = 'mialuna.story'
const STORY_PAGE_HOSTS = new Set([
  'youtube.com', 'youtu.be', 'vimeo.com', 'twitter.com', 'x.com',
  'instagram.com', 'facebook.com', 'fb.watch', 'tiktok.com',
  'open.spotify.com', 'soundcloud.com', 'twitch.tv',
])
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa']
const VIDEO_EXT = /\.(?:mp4|mov|webm|m4v|mkv)(?:[?#]|$)/i
const HASHTAG_RE = /(^|[^\p{L}\p{M}\p{N}_])#([\p{L}\p{M}\p{N}_]{1,64})/gu
const CONTROL_CHARS = /[\u0000-\u0009\u000B-\u001F\u007F]/g

export type StoryTextFont = 'classic' | 'bold' | 'serif' | 'mono' | 'italic'
export type StoryTextBackground = 'none' | 'solid' | 'veil'

export interface StoryTextOverlay {
  text: string
  x: number
  y: number
  scale: number
  rotation: number
  color: string
  font: StoryTextFont
  background: StoryTextBackground
}

export interface StoryArea {
  left: number
  top: number
  width: number
  height: number
}

export interface StoryPostLink {
  eventId: string
  relay?: string
  author?: string
  area?: StoryArea
}

export interface StoryMedia {
  url: string
  mimeType?: string
  sha256?: string
  dim?: string
  alt?: string
  blurhash?: string
  thumbhash?: string
  previewUrl?: string
  durationSeconds?: number
  fallbacks: string[]
}

export interface StoryItem {
  event: Event
  id: string
  author: string
  createdAt: number
  kind: number
  media: StoryMedia
  caption: string
  title?: string
  hashtags: string[]
  contentWarning?: string
  expiresAt?: number
  keep: boolean
  overlays: StoryTextOverlay[]
  link?: StoryPostLink
}

export interface StoryViewReceipt {
  viewerPubkey: string
  authorPubkey: string
  storyIds: string[]
  viewedAt: number
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function cleanStoryText(raw: string): string {
  return raw.replace(CONTROL_CHARS, '').trim().slice(0, STORY_MAX_TEXT_LENGTH).trimEnd()
}

export function isPublicStoryHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '').trim().replace(/\.$/, '')
  if (!host || host === 'localhost' || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false
  if (host.includes('%')) return false

  if (host.includes(':')) {
    // Permit only global-unicast IPv6. Refuse loopback, ULA, link-local,
    // multicast, unspecified, IPv4-mapped and documentation ranges.
    if (!/^[23][0-9a-f]{0,3}:/i.test(host)) return false
    if (/^2001:db8:/i.test(host)) return false
    return true
  }

  if (/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(host)) return false
  const parts = host.split('.')
  if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) {
    const [a, b, c] = parts.map(Number)
    if (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0 && c === 113)
    ) return false
    return true
  }
  if (/^[0-9.]+$/.test(host)) return false
  return true
}

export function isUsableStoryMediaUrl(raw: string): boolean {
  const safe = sanitizePublicHttpsUrl(raw)
  if (!safe) return false
  try {
    const url = new URL(safe)
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (url.username || url.password || !isPublicStoryHost(host)) return false
    return ![...STORY_PAGE_HOSTS].some((blocked) => host === blocked || host.endsWith(`.${blocked}`))
  } catch {
    return false
  }
}

export function isStoryEvent(event: Pick<Event, 'kind' | 'tags'>): boolean {
  if (event.kind === KIND_STORY) return true
  if (event.kind !== KIND_LEGACY_PHOTO_STORY && event.kind !== KIND_LEGACY_VIDEO_STORY) return false
  return event.tags.some((tag) =>
    tag.length >= 2 && (
      (tag[0] === 'L' && tag[1] === STORY_LABEL_NAMESPACE) ||
      (tag[0] === 'l' && (tag[1] === 'story' || tag[1] === 'mialuna:story'))
    ),
  )
}

export function extractStoryHashtags(text: string): string[] {
  const tags = new Set<string>()
  HASHTAG_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = HASHTAG_RE.exec(text)) !== null) tags.add(match[2].toLowerCase())
  return [...tags]
}

function parseOverlay(tag: string[]): StoryTextOverlay | null {
  if (tag[0] !== 'story-text' || !tag[1]) return null
  try {
    const raw = JSON.parse(tag[1]) as Record<string, unknown>
    const text = typeof raw.t === 'string' ? cleanStoryText(raw.t) : ''
    if (!text) return null
    const font = ['classic', 'bold', 'serif', 'mono', 'italic'].includes(String(raw.f))
      ? raw.f as StoryTextFont : 'classic'
    const background = ['none', 'solid', 'veil'].includes(String(raw.b))
      ? raw.b as StoryTextBackground : 'none'
    const color = typeof raw.c === 'string' && /^[0-9a-f]{6}$/i.test(raw.c) ? `#${raw.c}` : '#ffffff'
    return {
      text,
      x: clamp(finiteNumber(raw.x, 0.5), 0, 1),
      y: clamp(finiteNumber(raw.y, 0.5), 0, 1),
      scale: clamp(finiteNumber(raw.s, 1), 0.4, 5),
      rotation: clamp(finiteNumber(raw.r, 0), -Math.PI * 2, Math.PI * 2),
      color,
      font,
      background,
    }
  } catch {
    return null
  }
}

export function serializeStoryOverlay(overlay: StoryTextOverlay): string[] {
  const text = cleanStoryText(overlay.text)
  if (!text) return []
  const color = /^#[0-9a-f]{6}$/i.test(overlay.color) ? overlay.color.slice(1).toLowerCase() : 'ffffff'
  return ['story-text', JSON.stringify({
    t: text,
    x: Number(clamp(finiteNumber(overlay.x, 0.5), 0, 1).toFixed(4)),
    y: Number(clamp(finiteNumber(overlay.y, 0.5), 0, 1).toFixed(4)),
    s: Number(clamp(finiteNumber(overlay.scale, 1), 0.4, 5).toFixed(4)),
    r: Number(clamp(finiteNumber(overlay.rotation, 0), -Math.PI * 2, Math.PI * 2).toFixed(4)),
    c: color,
    f: overlay.font,
    b: overlay.background,
  })]
}

export function parseStoryArea(raw: string): StoryArea | undefined {
  const values = raw.split(',').map((part) => Number(part.trim()))
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) return undefined
  const [left, top, width, height] = values
  if (left < 0 || top < 0 || width <= 0 || height <= 0 || left + width > 1.001 || top + height > 1.001) return undefined
  return {
    left: clamp(left, 0, 1),
    top: clamp(top, 0, 1),
    width: clamp(width, 0.001, 1 - clamp(left, 0, 1)),
    height: clamp(height, 0.001, 1 - clamp(top, 0, 1)),
  }
}

export function parseStoryPostLink(tags: string[][]): StoryPostLink | undefined {
  const q = tags.find((tag) => tag[0] === 'q' && tag[1] && isValidHex64(tag[1]))
  if (!q) return undefined
  const relay = q[2]?.startsWith('wss://') ? q[2] : undefined
  const author = q[3] && isValidHex64(q[3]) ? q[3].toLowerCase() : undefined
  const areaValue = tags.find((tag) => tag[0] === 'story-card' && tag[1])?.[1]
  return {
    eventId: q[1].toLowerCase(),
    relay,
    author,
    area: areaValue ? parseStoryArea(areaValue) : undefined,
  }
}

export function parseStoryEvent(event: Event, nowSeconds = Math.floor(Date.now() / 1000)): StoryItem | null {
  if (!isStoryEvent(event)) return null
  // Close-friends audiences are not implemented by this public-relay client:
  // do not display a public event that claims a private audience.
  if (event.tags.some((tag) => tag[0] === 'audience' && tag[1] === 'close-friends')) return null

  const imeta = event.tags.find((tag) => tag[0] === 'imeta' && tag.length > 1)
  const fields: Record<string, string> = {}
  const fallbacks: string[] = []
  if (imeta) {
    for (const part of imeta.slice(1)) {
      const split = part.indexOf(' ')
      if (split <= 0) continue
      const key = part.slice(0, split)
      const value = part.slice(split + 1).trim()
      if (key === 'fallback') fallbacks.push(value)
      else fields[key] = value
    }
  }

  const bareUrl = event.tags.find((tag) => tag[0] === 'url' && tag[1])?.[1]
  const mediaUrl = fields.url || bareUrl
  if (!mediaUrl || !isUsableStoryMediaUrl(mediaUrl)) return null
  const preview = fields.image || fields.thumb || event.tags.find((tag) => ['image', 'thumb'].includes(tag[0]) && tag[1])?.[1]
  const mimeType = fields.m || undefined
  const extensionIsVideo = VIDEO_EXT.test(mediaUrl)
  const isVideo = mimeType?.toLowerCase().startsWith('video/') || (!mimeType?.toLowerCase().startsWith('image/') && extensionIsVideo)
  if (event.kind === KIND_LEGACY_PHOTO_STORY && isVideo) return null
  if (event.kind === KIND_LEGACY_VIDEO_STORY && !isVideo) return null

  const createdAt = event.created_at
  const expiresAt = Number(event.tags.find((tag) => tag[0] === 'expiration' && tag[1])?.[1])
  const title = event.tags.find((tag) => tag[0] === 'title' && tag[1]?.trim())?.[1]
  const contentWarning = event.tags.find((tag) => tag[0] === 'content-warning' && tag[1])?.[1]
  const explicitHashtags = event.tags.filter((tag) => tag[0] === 't' && tag[1]).map((tag) => tag[1].toLowerCase())
  const overlays = event.tags.map(parseOverlay).filter((value): value is StoryTextOverlay => Boolean(value)).slice(0, STORY_MAX_TEXT_OVERLAYS)
  const hashtags = [...new Set([...explicitHashtags, ...extractStoryHashtags(event.content), ...overlays.flatMap((overlay) => extractStoryHashtags(overlay.text))])]

  const item: StoryItem = {
    event,
    id: event.id,
    author: event.pubkey.toLowerCase(),
    createdAt,
    kind: event.kind,
    media: {
      url: mediaUrl,
      mimeType,
      sha256: fields.x,
      dim: fields.dim,
      alt: fields.alt,
      blurhash: fields.blurhash,
      thumbhash: fields.thumbhash,
      previewUrl: preview && isUsableStoryMediaUrl(preview) ? preview : undefined,
      durationSeconds: Number(fields.duration || event.tags.find((tag) => tag[0] === 'duration')?.[1]) || undefined,
      fallbacks: fallbacks.filter(isUsableStoryMediaUrl).slice(0, 5),
    },
    caption: event.content,
    title,
    hashtags,
    contentWarning,
    expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : undefined,
    keep: event.tags.some((tag) => tag[0] === 'story-keep' && tag[1] === 'true'),
    overlays,
    link: parseStoryPostLink(event.tags),
  }
  return isStoryExpired(item, nowSeconds) ? null : item
}

export function isStoryExpired(story: Pick<StoryItem, 'createdAt' | 'expiresAt'>, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (story.createdAt > nowSeconds + STORY_CLOCK_SKEW_SECONDS) return true
  const deadline = Math.min(story.expiresAt ?? story.createdAt + STORY_WINDOW_SECONDS, story.createdAt + STORY_WINDOW_SECONDS)
  return deadline <= nowSeconds
}

export function storyRemainingSeconds(story: Pick<StoryItem, 'createdAt' | 'expiresAt'>, nowSeconds = Math.floor(Date.now() / 1000)): number {
  const deadline = Math.min(story.expiresAt ?? story.createdAt + STORY_WINDOW_SECONDS, story.createdAt + STORY_WINDOW_SECONDS)
  return Math.max(0, deadline - nowSeconds)
}

export function buildStoryTags(input: {
  url: string
  mimeType: string
  sha256: string
  size: number
  dim?: string
  alt?: string
  caption: string
  title?: string
  contentWarning?: string
  overlays?: StoryTextOverlay[]
  keep?: boolean
  extraTags?: string[][]
  createdAt?: number
}): string[][] {
  if (!isUsableStoryMediaUrl(input.url)) throw new Error('Story media URL must be a public HTTPS media URL.')
  const createdAt = input.createdAt ?? Math.floor(Date.now() / 1000)
  const imeta = ['imeta', `url ${input.url}`, `m ${input.mimeType}`, `x ${input.sha256}`, `size ${input.size}`]
  if (input.dim) imeta.push(`dim ${input.dim}`)
  if (input.alt?.trim()) imeta.push(`alt ${cleanStoryText(input.alt)}`)
  const tags: string[][] = [
    imeta,
    ['published_at', String(createdAt)],
    ['L', STORY_LABEL_NAMESPACE],
    ['l', 'story', STORY_LABEL_NAMESPACE],
    ['expiration', String(createdAt + STORY_WINDOW_SECONDS)],
  ]
  if (input.title?.trim()) tags.push(['title', cleanStoryText(input.title)])
  if (input.contentWarning?.trim()) tags.push(['content-warning', cleanStoryText(input.contentWarning)])
  for (const overlay of (input.overlays ?? []).slice(0, STORY_MAX_TEXT_OVERLAYS)) {
    const tag = serializeStoryOverlay(overlay)
    if (tag.length) tags.push(tag)
  }
  if (input.keep) tags.push(['story-keep', 'true'])
  const hashtags = new Set([...extractStoryHashtags(input.caption), ...(input.overlays ?? []).flatMap((overlay) => extractStoryHashtags(overlay.text))])
  for (const tag of hashtags) tags.push(['t', tag])
  for (const tag of input.extraTags ?? []) {
    if (tag.length >= 2 && ['q', 'story-card'].includes(tag[0])) tags.push(tag)
  }
  tags.push(['client', 'Postilla'])
  return tags
}

export function buildStoryDeletionTags(stories: readonly Pick<StoryItem, 'id' | 'kind'>[]): string[][] {
  const tags: string[][] = []
  const ids = new Set<string>()
  for (const story of stories) {
    if (isValidHex64(story.id) && !ids.has(story.id.toLowerCase())) {
      ids.add(story.id.toLowerCase())
      tags.push(['e', story.id.toLowerCase()])
    }
  }
  const kinds = [...new Set(stories.map((story) => story.kind).filter((kind) => STORY_READ_KINDS.includes(kind as typeof STORY_READ_KINDS[number])))]
  for (const kind of kinds) tags.push(['k', String(kind)])
  return tags
}

export function buildStoryViewReceiptTags(storyIds: readonly string[], authorPubkey: string): string[][] | null {
  const author = authorPubkey.toLowerCase()
  if (!isValidHex64(author)) return null
  const ids = [...new Set(storyIds.map((id) => id.toLowerCase()))].slice(0, STORY_MAX_RECEIPT_IDS)
  if (ids.length === 0 || ids.some((id) => !isValidHex64(id))) return null
  return [...ids.map((id) => ['e', id]), ['p', author]]
}

export function parseStoryViewReceipt(
  rumor: Pick<Event, 'kind' | 'pubkey' | 'created_at' | 'tags' | 'content'>,
  expectedAuthor: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): StoryViewReceipt | null {
  const author = expectedAuthor.toLowerCase()
  const viewer = rumor.pubkey.toLowerCase()
  if (rumor.kind !== KIND_STORY_VIEW_RECEIPT || rumor.content !== '') return null
  if (!isValidHex64(author) || !isValidHex64(viewer) || viewer === author) return null
  if (rumor.created_at < nowSeconds - STORY_WINDOW_SECONDS || rumor.created_at > nowSeconds + 300) return null
  const pTags = rumor.tags.filter((tag) => tag[0] === 'p')
  const eTags = rumor.tags.filter((tag) => tag[0] === 'e')
  if (pTags.length !== 1 || pTags[0][1]?.toLowerCase() !== author) return null
  if (eTags.length === 0 || eTags.length > STORY_MAX_RECEIPT_IDS) return null
  if (rumor.tags.some((tag) => tag[0] !== 'e' && tag[0] !== 'p')) return null
  const ids = eTags.map((tag) => tag[1]?.toLowerCase() ?? '')
  if (ids.some((id) => !isValidHex64(id)) || new Set(ids).size !== ids.length) return null
  return { viewerPubkey: viewer, authorPubkey: author, storyIds: ids, viewedAt: rumor.created_at }
}
