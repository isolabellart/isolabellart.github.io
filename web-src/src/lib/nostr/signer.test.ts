import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fromBunker: vi.fn(),
  fromURI: vi.fn(),
  createNostrConnectURI: vi.fn(),
  poolDestroy: vi.fn(),
  poolEnsureRelay: vi.fn(),
  poolOptions: vi.fn(),
  poolSubscribe: vi.fn(),
  poolInstance: null as unknown,
}))

vi.mock('nostr-tools/nip46', () => ({
  BunkerSigner: {
    fromBunker: mocks.fromBunker,
    fromURI: mocks.fromURI,
  },
  createNostrConnectURI: mocks.createNostrConnectURI,
  parseBunkerInput: vi.fn(),
}))

vi.mock('nostr-tools/pool', () => ({
  SimplePool: vi.fn().mockImplementation((options) => {
    mocks.poolOptions(options)
    const instance = {
      close: vi.fn(),
      destroy: mocks.poolDestroy,
      ensureRelay: mocks.poolEnsureRelay,
      subscribe: mocks.poolSubscribe,
    }
    mocks.poolInstance = instance
    return instance
  }),
}))

import { Nip46BunkerSigner, waitForNip07Provider } from './signer'

const remotePubkey = 'a'.repeat(64)
const userPubkey = 'b'.repeat(64)

function fakeBunker() {
  return {
    bp: { pubkey: remotePubkey, relays: ['wss://relay.example'], secret: 'pairing-secret' },
    connect: vi.fn().mockResolvedValue(undefined),
    getPublicKey: vi.fn().mockResolvedValue(userPubkey),
    switchRelays: vi.fn().mockResolvedValue(false),
    close: vi.fn().mockResolvedValue(undefined),
    signEvent: vi.fn(),
    nip44Encrypt: vi.fn(),
    nip44Decrypt: vi.fn(),
  }
}

beforeEach(() => {
  vi.useRealTimers()
  mocks.fromBunker.mockReset()
  mocks.fromURI.mockReset()
  mocks.createNostrConnectURI.mockReset()
  mocks.poolDestroy.mockReset()
  mocks.poolEnsureRelay.mockReset()
  mocks.poolEnsureRelay.mockResolvedValue({ resubscribeBackoff: [] })
  mocks.poolOptions.mockReset()
  mocks.poolSubscribe.mockReset()
  mocks.poolInstance = null
  mocks.createNostrConnectURI.mockReturnValue(
    'nostrconnect://client?relay=wss%3A%2F%2Frelay.example&secret=pairing-secret',
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('NIP-07 provider restoration', () => {
  it('waits briefly for a provider injected after application startup', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { nostr: undefined })
    const pending = waitForNip07Provider(1_000)
    setTimeout(() => {
      ;(window as Window).nostr = {
        getPublicKey: async () => 'a'.repeat(64),
        signEvent: async () => ({}) as never,
      }
    }, 150)
    await vi.advanceTimersByTimeAsync(200)
    await expect(pending).resolves.toBe(true)
  })

  it('returns false when no provider appears before the timeout', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { nostr: undefined })
    const pending = waitForNip07Provider(250)
    await vi.advanceTimersByTimeAsync(300)
    await expect(pending).resolves.toBe(false)
  })
})

describe('NIP-46 session lifecycle', () => {
  it('restores an approved QR session from its stored bunker pointer, not the one-time QR URI', async () => {
    const bunker = fakeBunker()
    mocks.fromBunker.mockReturnValue(bunker)
    const reconnectData = {
      version: 2 as const,
      mode: 'nostr-connect' as const,
      clientSecret: '12'.repeat(32),
      bunkerPubkey: remotePubkey,
      relays: ['wss://relay.example'],
      userPubkey,
    }

    const signer = await Nip46BunkerSigner.restoreFromReconnectData(reconnectData)

    expect(mocks.fromBunker).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      { pubkey: remotePubkey, relays: ['wss://relay.example'], secret: null },
      { pool: expect.any(Object) },
    )
    expect(mocks.fromURI).not.toHaveBeenCalled()
    expect(bunker.connect).not.toHaveBeenCalled()
    expect(bunker.switchRelays).toHaveBeenCalledOnce()
    expect(signer.pubkey).toBe(userPubkey)
    signer.destroy()
  })


  it('repeats connect when restoring an Amber bunker:// session', async () => {
    const bunker = fakeBunker()
    mocks.fromBunker.mockReturnValue(bunker)
    const reconnectData = {
      version: 2 as const,
      mode: 'bunker' as const,
      clientSecret: '34'.repeat(32),
      bunkerPubkey: remotePubkey,
      relays: ['wss://relay.example'],
      userPubkey,
    }

    const signer = await Nip46BunkerSigner.restoreFromReconnectData(reconnectData)

    expect(mocks.fromBunker).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      { pubkey: remotePubkey, relays: ['wss://relay.example'], secret: null },
      { pool: expect.any(Object) },
    )
    expect(bunker.connect).toHaveBeenCalledOnce()
    expect(bunker.getPublicKey).toHaveBeenCalledOnce()
    expect(bunker.switchRelays).toHaveBeenCalledOnce()
    expect(signer.exportReconnectData()).toMatchObject({
      version: 2,
      mode: 'bunker',
      userPubkey,
    })
    signer.destroy()
  })

  it('keeps an approved Bunker session when optional relay switching fails', async () => {
    const bunker = fakeBunker()
    bunker.switchRelays.mockRejectedValueOnce(new Error('temporary relay timeout'))
    mocks.fromBunker.mockReturnValue(bunker)
    const reconnectData = { version: 2 as const, mode: 'bunker' as const, clientSecret: '34'.repeat(32), bunkerPubkey: remotePubkey, relays: ['wss://relay.example'], userPubkey }
    const signer = await Nip46BunkerSigner.restoreFromReconnectData(reconnectData)
    expect(bunker.connect).toHaveBeenCalledOnce()
    expect(bunker.getPublicKey).toHaveBeenCalledOnce()
    expect(signer.pubkey).toBe(userPubkey)
    expect(signer.exportReconnectData()).toMatchObject({ mode: 'bunker', relays: ['wss://relay.example'] })
    signer.destroy()
  })

  it('uses the same Nostr Connect QR handshake as Firewisp', async () => {
    const bunker = fakeBunker()
    mocks.fromURI.mockResolvedValue(bunker)
    vi.stubGlobal('window', {
      location: { href: 'https://postilla.isolabellart.it.com/web-preview/' },
    })

    const controller = new AbortController()
    const session = Nip46BunkerSigner.createQrSession()
    const options = mocks.createNostrConnectURI.mock.calls[0][0] as {
      relays: string[]
      secret: string
      name: string
      url: string
      image: string
    }

    expect(options.secret).toMatch(/^[a-f0-9]{32}$/)
    expect(options.relays).toEqual([
      'wss://relay.primal.net',
      'wss://relay.nsec.app',
      'wss://relay.damus.io',
    ])
    expect(options.name).toBe('Postilla Web')
    expect(options.url).toContain('/web-preview/')

    const signer = await session.waitForConnection(controller.signal)
    const clientSecret = mocks.fromURI.mock.calls[0][0] as Uint8Array

    expect(mocks.poolOptions).toHaveBeenCalledWith(undefined)
    expect(mocks.poolEnsureRelay).not.toHaveBeenCalled()
    expect(mocks.fromURI).toHaveBeenCalledWith(
      clientSecret,
      session.uri,
      { pool: expect.any(Object) },
    )
    expect(clientSecret.some((byte) => byte !== 0)).toBe(true)

    session.cancel()
    controller.abort()
    expect(clientSecret.some((byte) => byte !== 0)).toBe(true)
    expect(mocks.poolDestroy).not.toHaveBeenCalled()

    expect(signer.exportReconnectData()).toMatchObject({
      version: 2,
      mode: 'nostr-connect',
      bunkerPubkey: remotePubkey,
      userPubkey,
    })
    signer.destroy()
    expect(clientSecret.every((byte) => byte === 0)).toBe(true)
  })

})
