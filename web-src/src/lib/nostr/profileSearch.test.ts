import { describe, expect, it, vi } from 'vitest'
import { npubEncode, nprofileEncode } from 'nostr-tools/nip19'
import { resolveDirectPubkey, resolveNip05Pubkey } from './profileSearch'

describe('NIP-05 and direct profile search', () => {
  const pubkey = 'a'.repeat(64)

  it('resolves hex, npub and nprofile identifiers', () => {
    expect(resolveDirectPubkey(pubkey)).toBe(pubkey)
    expect(resolveDirectPubkey(npubEncode(pubkey))).toBe(pubkey)
    expect(resolveDirectPubkey(nprofileEncode({ pubkey, relays: ['wss://relay.damus.io'] }))).toBe(pubkey)
    expect(resolveDirectPubkey('npub1invalid')).toBeNull()
  })

  it('resolves a valid NIP-05 name using an isolated HTTPS request', async () => {
    let requestedUrl = ''
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return {
        ok: true,
        json: async () => ({ names: { alice: pubkey } }),
      } as Response
    })
    await expect(resolveNip05Pubkey('alice@example.com', fetchImpl as typeof fetch)).resolves.toBe(pubkey)
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(requestedUrl).toBe('https://example.com/.well-known/nostr.json?name=alice')
  })

  it('rejects malformed or unsafe NIP-05 domains and invalid pubkeys', async () => {
    const fetchImpl = vi.fn()
    await expect(resolveNip05Pubkey('alice@localhost', fetchImpl as unknown as typeof fetch)).resolves.toBeNull()
    await expect(resolveNip05Pubkey('alice@example.com:8443', fetchImpl as unknown as typeof fetch)).resolves.toBeNull()
    await expect(resolveNip05Pubkey('alice@example.com', (async () => ({
      ok: true, json: async () => ({ names: { alice: 'not-a-pubkey' } }),
    })) as unknown as typeof fetch)).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})