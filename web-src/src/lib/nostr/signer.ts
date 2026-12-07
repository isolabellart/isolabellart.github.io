import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  type Event,
  type EventTemplate,
} from 'nostr-tools/pure'
import * as nip44 from 'nostr-tools/nip44'
import { BunkerSigner, createNostrConnectURI, parseBunkerInput } from 'nostr-tools/nip46'
import { SimplePool } from 'nostr-tools/pool'
import { bytesToHex } from 'nostr-tools/utils'
import { FIREWISP_RELAY } from '../constants'

export type AuthMethod = 'nip07' | 'bunker' | 'local' | 'readonly'

export interface FireWispSigner {
  readonly method: AuthMethod
  readonly pubkey: string
  readonly canSign: boolean
  readonly canEncrypt: boolean
  signEvent(template: EventTemplate): Promise<Event>
  nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string>
  nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string>
  /** Only implemented by local signer for explicit user-initiated backup export */
  exportSecretKey?: () => Uint8Array
  destroy(): void
}

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>
      signEvent(event: EventTemplate): Promise<Event>
      nip44?: {
        encrypt(pubkey: string, plaintext: string): Promise<string>
        decrypt(pubkey: string, ciphertext: string): Promise<string>
      }
      nip04?: {
        encrypt(pubkey: string, plaintext: string): Promise<string>
        decrypt(pubkey: string, ciphertext: string): Promise<string>
      }
    }
    webln?: {
      enable(): Promise<void>
      sendPayment(paymentRequest: string): Promise<{ preimage: string }>
    }
  }
}

export class LocalKeySigner implements FireWispSigner {
  readonly method: AuthMethod = 'local'
  readonly pubkey: string
  readonly canSign = true
  readonly canEncrypt = true
  private privkey: Uint8Array
  private destroyed = false

  constructor(privkey: Uint8Array) {
    // Copy defensively so caller wiping its buffer doesn't corrupt signer state.
    this.privkey = new Uint8Array(privkey)
    this.pubkey = getPublicKey(this.privkey)
  }

  private assertAlive() {
    if (this.destroyed) throw new Error('Signer has been logged out and wiped')
  }

  async signEvent(template: EventTemplate): Promise<Event> {
    this.assertAlive()
    return finalizeEvent(template, this.privkey)
  }

  async nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string> {
    this.assertAlive()
    const key = nip44.v2.utils.getConversationKey(this.privkey, peerPubkey)
    return nip44.v2.encrypt(plaintext, key)
  }

  async nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string> {
    this.assertAlive()
    const key = nip44.v2.utils.getConversationKey(this.privkey, peerPubkey)
    return nip44.v2.decrypt(ciphertext, key)
  }

  exportSecretKey(): Uint8Array {
    this.assertAlive()
    return new Uint8Array(this.privkey)
  }

  destroy(): void {
    this.privkey.fill(0)
    this.destroyed = true
  }
}

export class Nip07Signer implements FireWispSigner {
  readonly method: AuthMethod = 'nip07'
  readonly pubkey: string
  readonly canSign = true
  readonly canEncrypt: boolean

  constructor(pubkey: string) {
    this.pubkey = pubkey
    this.canEncrypt = Boolean(window.nostr?.nip44)
  }

  static async connect(): Promise<Nip07Signer> {
    if (!window.nostr) {
      throw new Error('No Nostr browser extension (NIP-07) detected. Install Alby, nos2x, or Flamingo.')
    }
    const pubkey = await window.nostr.getPublicKey()
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) {
      throw new Error('Extension returned an invalid public key')
    }
    return new Nip07Signer(pubkey.toLowerCase())
  }

  async signEvent(template: EventTemplate): Promise<Event> {
    if (!window.nostr) throw new Error('NIP-07 extension unavailable')
    return window.nostr.signEvent(template)
  }

  async nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string> {
    if (!window.nostr?.nip44) {
      throw new Error('Your browser extension does not support NIP-44 encryption')
    }
    return window.nostr.nip44.encrypt(peerPubkey, plaintext)
  }

  async nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string> {
    if (!window.nostr?.nip44) {
      throw new Error('Your browser extension does not support NIP-44 decryption')
    }
    return window.nostr.nip44.decrypt(peerPubkey, ciphertext)
  }

  destroy(): void {
    // Nothing local to wipe.
  }
}

/**
 * Browser extensions may inject window.nostr after the application bundle starts.
 * Wait briefly before treating a previously saved NIP-07 session as unavailable.
 */
export async function waitForNip07Provider(timeoutMs = 5_000): Promise<boolean> {
  if (typeof window === 'undefined') return false
  if (window.nostr) return true

  return new Promise((resolve) => {
    let settled = false
    let interval: ReturnType<typeof setInterval> | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined

    const finish = (available: boolean) => {
      if (settled) return
      settled = true
      if (interval) clearInterval(interval)
      if (timeout) clearTimeout(timeout)
      resolve(available)
    }

    interval = setInterval(() => {
      if (window.nostr) finish(true)
    }, 100)
    timeout = setTimeout(() => finish(Boolean(window.nostr)), timeoutMs)
  })
}

export class ReadOnlySigner implements FireWispSigner {
  readonly method: AuthMethod = 'readonly'
  readonly pubkey: string
  readonly canSign = false
  readonly canEncrypt = false

  constructor(pubkey: string) {
    this.pubkey = pubkey.toLowerCase()
  }

  async signEvent(): Promise<Event> {
    throw new Error('Watch-only mode cannot sign events. Sign in with NIP-07, Bunker, or your key.')
  }

  async nip44Encrypt(): Promise<string> {
    throw new Error('Watch-only mode cannot encrypt DMs.')
  }

  async nip44Decrypt(): Promise<string> {
    throw new Error('Watch-only mode cannot decrypt DMs.')
  }

  destroy(): void {}
}

export interface Nip46ReconnectDataV2 {
  version: 2
  mode: 'bunker' | 'nostr-connect'
  clientSecret: string
  bunkerPubkey: string
  relays: string[]
  userPubkey: string
}

export type Nip46ReconnectData =
  | Nip46ReconnectDataV2
  | { mode: 'bunker-uri'; uri: string }
  | { mode: 'nostr-connect'; uri: string; clientSecret: string }

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function fromHex(value: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2}){32}$/i.test(value)) throw new Error('Invalid saved Nostr Connect client key.')
  return Uint8Array.from(value.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16))
}

function makeReconnectData(
  mode: Nip46ReconnectDataV2['mode'],
  bunker: BunkerSigner,
  clientSk: Uint8Array,
  userPubkey: string,
): Nip46ReconnectDataV2 {
  return {
    version: 2,
    mode,
    clientSecret: toHex(clientSk),
    bunkerPubkey: bunker.bp.pubkey,
    relays: [...bunker.bp.relays],
    userPubkey: userPubkey.toLowerCase(),
  }
}

export class Nip46BunkerSigner implements FireWispSigner {
  readonly method: AuthMethod = 'bunker'
  readonly pubkey: string
  readonly canSign = true
  readonly canEncrypt = true
  private bunker: BunkerSigner
  private clientSk: Uint8Array
  private pool: SimplePool
  private reconnectData: Nip46ReconnectData

  private constructor(
    pubkey: string,
    bunker: BunkerSigner,
    clientSk: Uint8Array,
    pool: SimplePool,
    reconnectData: Nip46ReconnectData,
  ) {
    this.pubkey = pubkey.toLowerCase()
    this.bunker = bunker
    this.clientSk = clientSk
    this.pool = pool
    this.reconnectData = reconnectData
  }

  static async connectWithUri(bunkerUri: string): Promise<{
    signer: Nip46BunkerSigner
    bunkerUri: string
  }> {
    const cleanUri = bunkerUri.trim()
    const bp = await parseBunkerInput(cleanUri)
    if (!bp) throw new Error('Invalid bunker:// URI or NIP-05 bunker address')

    const clientSk = generateSecretKey()
    const pool = new SimplePool()
    let bunker: BunkerSigner | null = null
    try {
      bunker = BunkerSigner.fromBunker(clientSk, bp, { pool })
      await bunker.connect()
      const pubkey = await bunker.getPublicKey()
      // Let the remote signer select the preferred relay set for this session.
      await bunker.switchRelays()
      const reconnectData = makeReconnectData('bunker', bunker, clientSk, pubkey)
      return {
        signer: new Nip46BunkerSigner(pubkey, bunker, clientSk, pool, reconnectData),
        bunkerUri: cleanUri,
      }
    } catch (error) {
      try { await bunker?.close() } catch { /* ignore cleanup errors */ }
      clientSk.fill(0)
      pool.destroy()
      throw error
    }
  }

  static createQrSession(): {
    uri: string
    waitForConnection: (signal?: AbortSignal) => Promise<Nip46BunkerSigner>
    cancel: () => void
  } {
    const clientSk = generateSecretKey()
    const clientPubkey = getPublicKey(clientSk)
    const secret = bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
    const relays = [FIREWISP_RELAY, 'wss://relay.nsec.app', 'wss://relay.damus.io']
    const appUrl = typeof window !== 'undefined'
      ? new URL('.', window.location.href).toString()
      : 'https://postilla.isolabellart.it.com/app/'
    const uri = createNostrConnectURI({
      clientPubkey,
      relays,
      secret,
      name: 'Postilla Web',
      url: appUrl,
      image: new URL('postilla-mark.svg', appUrl).toString(),
    })
    // Keep pairing aligned with Firewisp: one SimplePool and the standard
    // fromURI handshake, without wrapping its subscription callbacks.
    const pool = new SimplePool()
    let cancelled = false
    let transferred = false
    let waitStarted = false
    let clientKeyWiped = false

    const wipeClientKey = () => {
      if (transferred || clientKeyWiped) return
      clientSk.fill(0)
      clientKeyWiped = true
    }

    const cancel = () => {
      // Once returned, the connected signer owns this key and pool.
      if (cancelled || transferred) return
      cancelled = true
      try { pool.close(relays) } catch { /* ignore cleanup errors */ }
      if (!waitStarted) wipeClientKey()
    }

    const waitForConnection = async (signal?: AbortSignal): Promise<Nip46BunkerSigner> => {
      if (signal?.aborted || cancelled) {
        cancel()
        throw new DOMException('Cancelled', 'AbortError')
      }

      waitStarted = true
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        const bunker = await BunkerSigner.fromURI(clientSk, uri, { pool })
        if (cancelled || signal?.aborted) {
          await bunker.close().catch(() => {})
          throw new DOMException('Cancelled', 'AbortError')
        }

        const pubkey = await bunker.getPublicKey()
        if (cancelled || signal?.aborted) {
          await bunker.close().catch(() => {})
          throw new DOMException('Cancelled', 'AbortError')
        }

        const reconnectData = makeReconnectData('nostr-connect', bunker, clientSk, pubkey)
        transferred = true
        return new Nip46BunkerSigner(pubkey, bunker, clientSk, pool, reconnectData)
      } catch (error) {
        if (!transferred) {
          wipeClientKey()
          try { pool.destroy() } catch { /* ignore cleanup errors */ }
        }
        if (cancelled || signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
        throw error
      } finally {
        signal?.removeEventListener('abort', cancel)
      }
    }

    return { uri, waitForConnection, cancel }
  }

  static async restoreFromReconnectData(data: Nip46ReconnectData): Promise<Nip46BunkerSigner> {
    if ('version' in data && data.version === 2) {
      const clientSk = fromHex(data.clientSecret)
      const pool = new SimplePool()
      let bunker: BunkerSigner | null = null
      try {
        // A QR URI is a one-time pairing request. On later launches, reconnect
        // with the previously approved remote signer and the same local client key.
        bunker = BunkerSigner.fromBunker(clientSk, {
          pubkey: data.bunkerPubkey,
          relays: [...data.relays],
          // NIP-46 connect secrets are single-use; an established session
          // reconnects with the retained client key and no pairing secret.
          secret: null,
        }, { pool })
        // A bunker:// login begins with connect(). Repeat it on restore using
        // the retained client key and no spent one-time secret; paired Amber
        // connections acknowledge this repeated connect without a new pairing.
        if (data.mode === 'bunker') await bunker.connect()
        const pubkey = await bunker.getPublicKey()
        if (pubkey.toLowerCase() !== data.userPubkey.toLowerCase()) {
          throw new Error('The saved NIP-46 session returned a different Nostr account.')
        }
        // Relay switching is optional. A temporary get_relays failure must not
        // invalidate a session that has already authenticated successfully.
        try {
          await bunker.switchRelays()
        } catch {
          // Keep the previously saved relay set and continue with the valid signer.
        }
        const reconnectData = makeReconnectData(data.mode, bunker, clientSk, pubkey)
        return new Nip46BunkerSigner(pubkey, bunker, clientSk, pool, reconnectData)
      } catch (error) {
        clientSk.fill(0)
        try { await bunker?.close() } catch { /* ignore cleanup errors */ }
        try { pool.destroy() } catch { /* ignore cleanup errors */ }
        throw error
      }
    }

    // Backward compatibility for encrypted sessions created by the earlier preview.
    if (data.mode === 'bunker-uri') {
      const connected = await Nip46BunkerSigner.connectWithUri(data.uri)
      return connected.signer
    }

    if ('uri' in data && data.mode === 'nostr-connect') {
      const clientSk = fromHex(data.clientSecret)
      const pool = new SimplePool()
      let bunker: BunkerSigner | null = null
      try {
        bunker = await BunkerSigner.fromURI(clientSk, data.uri, { pool })
        const pubkey = await bunker.getPublicKey()
        const reconnectData = makeReconnectData('nostr-connect', bunker, clientSk, pubkey)
        return new Nip46BunkerSigner(pubkey, bunker, clientSk, pool, reconnectData)
      } catch (error) {
        try { await bunker?.close() } catch { /* ignore cleanup errors */ }
        clientSk.fill(0)
        pool.destroy()
        throw error
      }
    }

    throw new Error('Unsupported saved NIP-46 connection format.')
  }

  exportReconnectData(): Nip46ReconnectData {
    return { ...this.reconnectData }
  }

  async signEvent(template: EventTemplate): Promise<Event> {
    return this.bunker.signEvent(template)
  }

  async nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string> {
    return this.bunker.nip44Encrypt(peerPubkey, plaintext)
  }

  async nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string> {
    return this.bunker.nip44Decrypt(peerPubkey, ciphertext)
  }

  destroy(): void {
    this.bunker.close().catch(() => {})
    this.clientSk.fill(0)
    try {
      this.pool.destroy()
    } catch {
      // ignore
    }
  }
}
