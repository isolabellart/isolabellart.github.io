import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, type Event } from 'nostr-tools/pure'
import {
  KIND_STORY, KIND_LEGACY_PHOTO_STORY, KIND_LEGACY_VIDEO_STORY,
  buildStoryDeletionTags, buildStoryViewReceiptTags, isPublicStoryHost,
  isStoryEvent, isStoryExpired, isUsableStoryMediaUrl, parseStoryEvent,
  parseStoryViewReceipt, serializeStoryOverlay, type StoryItem,
} from './stories'

function makeEvent(kind: number, tags: string[][], content = '', createdAt = Math.floor(Date.now() / 1000)): Event {
  const secret = generateSecretKey()
  try { return finalizeEvent({ kind, tags, content, created_at: createdAt }, secret) }
  finally { secret.fill(0) }
}
const media = 'https://cdn.example.test/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.jpg'

describe('Postilla Stories Nostr protocol', () => {
  it('recognises kind 1418 and only labelled legacy kinds 20/22', () => {
    expect(isStoryEvent({ kind: KIND_STORY, tags: [] } as unknown as Event)).toBe(true)
    expect(isStoryEvent({ kind: KIND_LEGACY_PHOTO_STORY, tags: [['L', 'mialuna.story']] } as unknown as Event)).toBe(true)
    expect(isStoryEvent({ kind: KIND_LEGACY_VIDEO_STORY, tags: [['l', 'mialuna:story']] } as unknown as Event)).toBe(true)
    expect(isStoryEvent({ kind: 20, tags: [['imeta', `url ${media}`]] } as unknown as Event)).toBe(false)
    expect(isStoryEvent({ kind: 1, tags: [] } as unknown as Event)).toBe(false)
  })
  it('parses imeta, overlays, hashtags, expiry, keep and linked event metadata', () => {
    const storyCreatedAt = Math.floor(Date.now() / 1000)
    const event = makeEvent(KIND_STORY, [
      ['imeta', `url ${media}`, 'm image/jpeg', 'x ' + 'a'.repeat(64), 'dim 1080x1920', 'alt A studio painting'],
      ['story-text', JSON.stringify({ t: 'Atelier #Genova', x: 0.25, y: 0.7, s: 1.4, r: 0.2, c: 'f08a32', f: 'serif', b: 'veil' })],
      ['q', 'b'.repeat(64), 'wss://relay.damus.io', 'c'.repeat(64)],
      ['title', 'Evening studio'], ['expiration', String(storyCreatedAt + 7200)], ['story-keep', 'true'], ['t', 'art'],
    ], 'A new canvas #Painting', storyCreatedAt)
    const parsed = parseStoryEvent(event, storyCreatedAt + 10)
    expect(parsed).not.toBeNull()
    expect(parsed?.media).toMatchObject({ mimeType: 'image/jpeg', dim: '1080x1920', alt: 'A studio painting' })
    expect(parsed?.title).toBe('Evening studio')
    expect(parsed?.keep).toBe(true)
    expect(parsed?.hashtags.sort()).toEqual(['art', 'genova', 'painting'])
    expect(parsed?.overlays[0]).toMatchObject({ text: 'Atelier #Genova', font: 'serif', background: 'veil', color: '#f08a32' })
    expect(parsed?.link?.eventId).toBe('b'.repeat(64))
    expect(parsed?.expiresAt).toBe(storyCreatedAt + 7200)
  })
  it('rejects close-friends claims, unsafe media hosts and non-media legacy mismatches', () => {
    expect(parseStoryEvent(makeEvent(KIND_STORY, [['imeta', `url ${media}`], ['audience', 'close-friends']]))).toBeNull()
    expect(parseStoryEvent(makeEvent(KIND_STORY, [['imeta', 'url https://127.0.0.1/photo.jpg']]))).toBeNull()
    expect(parseStoryEvent(makeEvent(KIND_STORY, [['imeta', 'url https://youtu.be/abcd1234']]))).toBeNull()
    const wrongKind = makeEvent(KIND_LEGACY_PHOTO_STORY, [['L', 'mialuna.story'], ['imeta', 'url https://cdn.example.test/movie.mp4', 'm video/mp4']])
    expect(parseStoryEvent(wrongKind)).toBeNull()
  })
  it('expires Stories at 24 hours or the earlier explicit expiration', () => {
    const createdAt = Math.floor(Date.now() / 1000)
    expect(isStoryExpired({ createdAt }, createdAt + 86_399)).toBe(false)
    expect(isStoryExpired({ createdAt }, createdAt + 86_400)).toBe(true)
    expect(isStoryExpired({ createdAt, expiresAt: createdAt + 600 }, createdAt + 601)).toBe(true)
    expect(isStoryExpired({ createdAt }, createdAt - 601)).toBe(true)
  })
  it('clamps and round-trips the text overlay format used by Postilla Android', () => {
    const overlay = serializeStoryOverlay({ text: '  Ciao\u0001 mondo  ', x: 2, y: -1, scale: 99, rotation: 0, color: '#f08a32', font: 'bold', background: 'solid' })
    const story = parseStoryEvent(makeEvent(KIND_STORY, [['imeta', `url ${media}`], overlay]))
    expect(story?.overlays[0]).toMatchObject({ text: 'Ciao mondo', x: 1, y: 0, scale: 5, color: '#f08a32', font: 'bold', background: 'solid' })
  })
  it('builds deletion and private view receipt tags without losing event kinds', () => {
    const story = parseStoryEvent(makeEvent(KIND_STORY, [['imeta', `url ${media}`]])) as StoryItem
    expect(buildStoryDeletionTags([story])).toEqual([['e', story.id], ['k', '1418']])
    expect(buildStoryViewReceiptTags(['a'.repeat(64), 'a'.repeat(64)], 'b'.repeat(64))).toEqual([['e', 'a'.repeat(64)], ['p', 'b'.repeat(64)]])
    expect(buildStoryViewReceiptTags(['bad'], 'b'.repeat(64))).toBeNull()
  })
  it('accepts only recent private kind-1417 receipts addressed to the story author', () => {
    const now = Math.floor(Date.now() / 1000), author = 'a'.repeat(64), viewer = 'b'.repeat(64), storyId = 'c'.repeat(64)
    const valid = { kind: 1417, pubkey: viewer, created_at: now, content: '', tags: [['e', storyId], ['p', author]] }
    expect(parseStoryViewReceipt(valid, author, now)).toMatchObject({ viewerPubkey: viewer, authorPubkey: author, storyIds: [storyId] })
    expect(parseStoryViewReceipt({ ...valid, content: 'public disclosure' }, author, now)).toBeNull()
    expect(parseStoryViewReceipt({ ...valid, tags: [['e', storyId], ['p', 'd'.repeat(64)]] }, author, now)).toBeNull()
    expect(parseStoryViewReceipt({ ...valid, created_at: now - 86_401 }, author, now)).toBeNull()
    expect(parseStoryViewReceipt({ ...valid, pubkey: author }, author, now)).toBeNull()
  })
  it('allows public IP media but blocks private, special and alternate-address hosts', () => {
    expect(isPublicStoryHost('8.8.8.8')).toBe(true)
    expect(isPublicStoryHost('10.0.0.1')).toBe(false)
    expect(isPublicStoryHost('172.20.0.1')).toBe(false)
    expect(isPublicStoryHost('100.64.0.1')).toBe(false)
    expect(isPublicStoryHost('2130706433')).toBe(false)
    expect(isPublicStoryHost('::1')).toBe(false)
    expect(isPublicStoryHost('2606:4700:4700::1111')).toBe(true)
    expect(isUsableStoryMediaUrl('http://cdn.example.test/photo.jpg')).toBe(false)
    expect(isUsableStoryMediaUrl('https://cdn.example.test/photo.jpg')).toBe(true)
  })
})
