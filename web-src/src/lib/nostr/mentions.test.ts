import { describe, expect, it } from 'vitest'
import { nprofileEncode, npubEncode } from 'nostr-tools/nip19'
import { applyMentionInsertion, detectMentionTrigger, extractMentionPubkeysFromContent, rankMentionCandidates } from './mentions'

describe('Nostr mention helpers', () => {
  const alice = 'a'.repeat(64)
  const bob = 'b'.repeat(64)
  const profiles = {
    [alice]: { pubkey: alice, name: 'alice', display_name: 'Alice', nip05: 'alice@example.com' },
    [bob]: { pubkey: bob, name: 'bob', display_name: 'Bob' },
  }

  it('detects an @ token only at a natural boundary before the cursor', () => {
    expect(detectMentionTrigger('Hello @ali', 10)).toMatchObject({ startIndex: 6, endIndex: 10, query: 'ali' })
    expect(detectMentionTrigger('mail@alice.com', 8)).toBeNull()
    expect(detectMentionTrigger('Hello @ali there', 15)).toBeNull()
  })

  it('ranks followed profiles ahead of cached matches', () => {
    const ranked = rankMentionCandidates({ query: '', profiles, follows: [bob], limit: 5 })
    expect(ranked[0]).toMatchObject({ pubkey: bob, badge: 'Following' })
  })

  it('inserts a NIP-19 profile mention and returns the correct caret position', () => {
    const result = applyMentionInsertion('Hello @ali!', 6, 10, alice, ['wss://relay.damus.io'])
    expect(result.text).toContain('nostr:' + nprofileEncode({ pubkey: alice, relays: ['wss://relay.damus.io'] }))
    expect(result.text.endsWith('!')).toBe(true)
    expect(result.cursorPosition).toBe(result.text.indexOf('!'))
  })

  it('extracts distinct pubkeys from npub and nprofile tokens', () => {
    const content = 'Hi nostr:' + npubEncode(alice) + ' and nostr:' + nprofileEncode({ pubkey: bob, relays: [] }) + ' and nostr:' + npubEncode(alice)
    expect(extractMentionPubkeysFromContent(content)).toEqual([alice, bob])
  })
})