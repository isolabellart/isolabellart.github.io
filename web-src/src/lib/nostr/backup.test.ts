import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { extractMediaUrlsFromEvents, parseJsonlBackup, serializeEventsToJsonl } from './backup'

function signedEvent(content = 'Hello https://cdn.example.com/image.jpg') {
  const key = generateSecretKey()
  try { return finalizeEvent({ kind: 1, created_at: 1_700_000_000, tags: [], content }, key) }
  finally { key.fill(0) }
}

describe('Nostr JSONL backup', () => {
  it('serializes verified events once and in newest-first order', () => {
    const first = signedEvent('first')
    const second = signedEvent('second')
    const jsonl = serializeEventsToJsonl([first, second, first])
    expect(jsonl.trim().split('\n')).toHaveLength(2)
    expect(parseJsonlBackup(jsonl).validCount).toBe(2)
  })

  it('verifies signatures and excludes malformed, duplicate and foreign-author lines', () => {
    const valid = signedEvent('valid')
    const invalid = { ...valid, content: 'tampered' }
    const raw = [JSON.stringify(valid), JSON.stringify(valid), JSON.stringify(invalid), '{not json', JSON.stringify(signedEvent('foreign'))].join('\n')
    const parsed = parseJsonlBackup(raw, valid.pubkey)
    expect(parsed.validCount).toBe(1)
    expect(parsed.duplicateCount).toBe(1)
    expect(parsed.invalidSignatureCount).toBe(1)
    expect(parsed.malformedLineCount).toBe(1)
    expect(parsed.foreignAuthorCount).toBe(1)
  })

  it('extracts unique safe HTTPS media URLs', () => {
    const event = signedEvent('Look https://cdn.example.com/one.jpg and https://127.0.0.1/private.jpg')
    expect(extractMediaUrlsFromEvents([event])).toEqual(['https://cdn.example.com/one.jpg'])
  })

  it('does not serialize events with invalid signatures', () => {
    const valid = signedEvent('valid')
    const invalid = { ...valid, content: 'altered' }
    expect(serializeEventsToJsonl([invalid as typeof valid])).toBe('')
  })
})