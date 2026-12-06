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
    expect(bunker.switchRelays).toHaveBeenCalledOnce()
    expect(signer.pubkey).toBe(userPubkey)
    signer.destroy()
  })

  it('passes cancellation to nostr-tools and does not close a transferred QR session', async () => {
    const bunker = fakeBunker()
    mocks.fromURI.mockResolvedValue(bunker)
    vi.stubGlobal('window', {
      location: { href: 'https://postilla.isolabellart.it.com/web-preview/' },
    })

    const controller = new AbortController()
    const session = Nip46BunkerSigner.createQrSession()
    const relay = { resubscribeBackoff: [] as number[] }
    mocks.poolEnsureRelay.mockResolvedValue(relay)
    await session.prepare(controller.signal)

    expect(mocks.poolOptions).toHaveBeenCalledWith({ enableReconnect: true })
    expect(mocks.poolEnsureRelay).toHaveBeenCalledTimes(5)
    expect(relay.resubscribeBackoff).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000])

    const signer = await session.waitForConnection(controller.signal)
    const clientSecret = mocks.fromURI.mock.calls[0][0] as Uint8Array

    expect(mocks.fromURI).toHaveBeenCalledWith(
      clientSecret,
      session.uri,
      { pool: expect.any(Object) },
      controller.signal,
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

  it('reopens a QR NIP-46 subscription after all relays close', async () => {
    vi.useFakeTimers()
    const oncloseCallbacks: Array<(reasons: Array<{ url: string; reason: string }>) => void> = []
    mocks.poolSubscribe.mockImplementation((_relays: string[], _filter: unknown, params: {
      onclose?: (reasons: Array<{ url: string; reason: string }>) => void
    }) => {
      if (params.onclose) oncloseCallbacks.push(params.onclose)
      return {
        close: vi.fn((reason?: string) =>
          params.onclose?.([{ url: 'wss://relay.example', reason: reason ?? 'closed by caller' }]),
        ),
      }
    })
    vi.stubGlobal('window', {
      location: { href: 'https://postilla.isolabellart.it.com/web-preview/' },
    })

    const session = Nip46BunkerSigner.createQrSession()
    const pool = mocks.poolInstance as {
      subscribe: (
        relays: string[],
        filter: unknown,
        params: { onclose: (reasons: Array<{ url: string; reason: string }>) => void },
      ) => { close: (reason?: string) => void }
    }
    const onclose = vi.fn()
    const subscription = pool.subscribe(
      ['wss://relay.example'],
      { kinds: [24133] },
      { onclose },
    )

    expect(mocks.poolSubscribe).toHaveBeenCalledTimes(1)
    oncloseCallbacks[0]([{ url: 'wss://relay.example', reason: 'socket closed' }])
    await vi.advanceTimersByTimeAsync(999)
    expect(mocks.poolSubscribe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.poolSubscribe).toHaveBeenCalledTimes(2)

    oncloseCallbacks[1]([{ url: 'wss://relay.example', reason: 'socket closed again' }])
    subscription.close()
    expect(onclose).toHaveBeenCalledOnce()
    session.cancel()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.poolSubscribe).toHaveBeenCalledTimes(2)
  })

  it('refuses to start pairing when no relay can be reached', async () => {
    mocks.poolEnsureRelay.mockRejectedValue(new Error('offline'))
    vi.stubGlobal('window', {
      location: { href: 'https://postilla.isolabellart.it.com/web-preview/' },
    })
    const session = Nip46BunkerSigner.createQrSession()

    await expect(session.prepare()).rejects.toThrow(
      'Could not connect to any Nostr relay.',
    )
    session.cancel()
    expect(mocks.fromURI).not.toHaveBeenCalled()
  })
})
