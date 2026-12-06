import { create } from 'zustand'
import * as nip19 from 'nostr-tools/nip19'
import { hexToBytes } from 'nostr-tools/utils'
import {
  LocalKeySigner,
  Nip07Signer,
  Nip46BunkerSigner,
  ReadOnlySigner,
  waitForNip07Provider,
  type AuthMethod,
  type FireWispSigner,
  type Nip46ReconnectData,
} from '../nostr/signer'
import { createNewMnemonic, derivePrivkeyFromMnemonic, isLikelyMnemonic } from '../crypto/nip06'
import { decryptNcryptsec, encryptNcryptsec, isNcryptsec } from '../crypto/nip49'
import { isValidHex64 } from '../sanitize'
import { saveDeviceSecret, loadDeviceSecret, removeDeviceSecret } from '../crypto/deviceVault'
import { useSettingsStore } from './useSettingsStore'
import { useNostrStore } from './useNostrStore'

const SESSION_META_KEY = 'firewisp_auth_meta_v1'
const ENCRYPTED_VAULT_KEY = 'firewisp_ncryptsec_vault_v1'

interface StoredAuthMeta {
  method: 'nip07' | 'readonly' | 'vault' | 'bunker'
  pubkey?: string
}

export interface AuthState {
  signer: FireWispSigner | null
  pubkey: string | null
  method: AuthMethod | null
  hasEncryptedVault: boolean
  pendingMnemonicBackup: string | null
  authModalOpen: boolean
  authRestoreError: string | null

  openAuthModal: () => void
  closeAuthModal: () => void

  restoreSession: () => Promise<void>
  loginWithNip07: () => Promise<void>
  loginWithBunkerUri: (uri: string) => Promise<void>
  attachBunkerSigner: (signer: Nip46BunkerSigner) => Promise<void>
  loginWithKeyInput: (input: string, passphrase?: string) => Promise<void>
  unlockEncryptedVault: (passphrase: string) => Promise<void>
  saveEncryptedVault: (passphrase: string) => string
  clearEncryptedVault: () => void
  createNewAccount: () => string
  confirmAccountBackup: () => void
  exportNcryptsec: (passphrase: string) => string
  logout: () => void
}

function readMeta(): StoredAuthMeta | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(SESSION_META_KEY)
    return raw ? (JSON.parse(raw) as StoredAuthMeta) : null
  } catch {
    return null
  }
}

function writeMeta(meta: StoredAuthMeta | null) {
  if (typeof localStorage === 'undefined') return
  if (!meta) {
    localStorage.removeItem(SESSION_META_KEY)
  } else {
    localStorage.setItem(SESSION_META_KEY, JSON.stringify(meta))
  }
}

function hasVault(): boolean {
  if (typeof localStorage === 'undefined') return false
  return Boolean(localStorage.getItem(ENCRYPTED_VAULT_KEY))
}

let restoreInFlight: Promise<void> | null = null

export const useAuthStore = create<AuthState>((set, get) => ({
  signer: null,
  pubkey: null,
  method: null,
  hasEncryptedVault: hasVault(),
  pendingMnemonicBackup: null,
  authModalOpen: false,
  authRestoreError: null,

  openAuthModal: () => set({ authModalOpen: true, authRestoreError: null }),
  closeAuthModal: () => set({ authModalOpen: false, authRestoreError: null }),

  restoreSession: () => {
    if (get().signer) return Promise.resolve()
    if (restoreInFlight) return restoreInFlight

    const restore = async () => {
      const meta = readMeta()
      if (!meta) return

      if (meta.method === 'readonly' && meta.pubkey && isValidHex64(meta.pubkey)) {
        const signer = new ReadOnlySigner(meta.pubkey)
        set({ signer, pubkey: signer.pubkey, method: 'readonly' })
        return
      }

      if (meta.method === 'vault') {
        set({ hasEncryptedVault: hasVault(), authModalOpen: hasVault() })
        return
      }

      if (meta.method === 'nip07') {
        // Allow browser extensions a short window to inject the NIP-07 provider.
        if (!await waitForNip07Provider()) {
          set({ authModalOpen: true })
          return
        }
        try {
          const signer = await Nip07Signer.connect()
          writeMeta({ method: 'nip07', pubkey: signer.pubkey })
          set({ signer, pubkey: signer.pubkey, method: 'nip07', authModalOpen: false })
        } catch {
          // The extension may be locked or its site permission may need approval.
          set({ authModalOpen: true })
        }
        return
      }

      if (meta.method === 'bunker') {
        try {
          const saved = await loadDeviceSecret('nostr-bunker-session')
          if (!saved) throw new Error('The saved NIP-46 connection is missing from this browser.')
          const reconnectData = JSON.parse(saved) as Nip46ReconnectData
          const signer = await Nip46BunkerSigner.restoreFromReconnectData(reconnectData)
          // Also upgrades older encrypted preview records to the reconnectable v2 shape.
          await saveDeviceSecret('nostr-bunker-session', JSON.stringify(signer.exportReconnectData()))
          set({
            signer,
            pubkey: signer.pubkey,
            method: 'bunker',
            authModalOpen: false,
            authRestoreError: null,
          })
        } catch (error) {
          // Keep the encrypted credential so the user can retry or choose another signer.
          set({
            authModalOpen: true,
            authRestoreError: error instanceof Error
              ? error.message
              : 'Unable to restore the saved NIP-46 connection.',
          })
        }
      }
    }

    restoreInFlight = restore().finally(() => {
      restoreInFlight = null
    })
    return restoreInFlight
  },

  loginWithNip07: async () => {
    const prev = get().signer
    const signer = await Nip07Signer.connect()
    prev?.destroy()
    writeMeta({ method: 'nip07', pubkey: signer.pubkey })
    set({
      signer,
      pubkey: signer.pubkey,
      method: 'nip07',
      pendingMnemonicBackup: null,
      authModalOpen: false,
    })
  },

  loginWithBunkerUri: async (uri: string) => {
    const prev = get().signer
    const { signer } = await Nip46BunkerSigner.connectWithUri(uri)
    try {
      await saveDeviceSecret('nostr-bunker-session', JSON.stringify(signer.exportReconnectData()))
    } catch (error) {
      signer.destroy()
      throw new Error(error instanceof Error
        ? `NIP-46 connected, but this browser cannot securely remember the session: ${error.message}`
        : 'NIP-46 connected, but secure browser storage is unavailable.')
    }
    prev?.destroy()
    writeMeta({ method: 'bunker', pubkey: signer.pubkey })
    set({
      signer,
      pubkey: signer.pubkey,
      method: 'bunker',
      pendingMnemonicBackup: null,
      authModalOpen: false,
      authRestoreError: null,
    })
  },

  attachBunkerSigner: async (signer: Nip46BunkerSigner) => {
    try {
      await saveDeviceSecret('nostr-bunker-session', JSON.stringify(signer.exportReconnectData()))
    } catch (error) {
      signer.destroy()
      throw new Error(error instanceof Error
        ? `Nostr Connect succeeded, but this browser cannot securely remember the session: ${error.message}`
        : 'Nostr Connect succeeded, but secure browser storage is unavailable.')
    }
    get().signer?.destroy()
    writeMeta({ method: 'bunker', pubkey: signer.pubkey })
    set({
      signer,
      pubkey: signer.pubkey,
      method: 'bunker',
      pendingMnemonicBackup: null,
      authModalOpen: false,
      authRestoreError: null,
    })
  },

  loginWithKeyInput: async (rawInput: string, passphrase = '') => {
    const trimmed = rawInput.trim()
    if (!trimmed) throw new Error('Enter a key, recovery phrase, or npub')

    const lower = trimmed.toLowerCase()

    // 1. NIP-49 ncryptsec
    if (isNcryptsec(trimmed)) {
      const priv = decryptNcryptsec(trimmed, passphrase)
      try {
        const signer = new LocalKeySigner(priv)
        get().signer?.destroy()
        writeMeta(null)
        set({
          signer,
          pubkey: signer.pubkey,
          method: 'local',
          pendingMnemonicBackup: null,
          authModalOpen: false,
        })
      } finally {
        priv.fill(0)
      }
      return
    }

    // 2. NIP-06 12/24-word mnemonic
    if (isLikelyMnemonic(trimmed)) {
      const priv = derivePrivkeyFromMnemonic(trimmed, passphrase)
      try {
        const signer = new LocalKeySigner(priv)
        get().signer?.destroy()
        writeMeta(null)
        set({
          signer,
          pubkey: signer.pubkey,
          method: 'local',
          pendingMnemonicBackup: null,
          authModalOpen: false,
        })
      } finally {
        priv.fill(0)
      }
      return
    }

    // 3. nsec1...
    if (lower.startsWith('nsec1')) {
      const decoded = nip19.decode(lower)
      if (decoded.type !== 'nsec') throw new Error('Invalid nsec key')
      const priv = new Uint8Array(decoded.data)
      try {
        const signer = new LocalKeySigner(priv)
        get().signer?.destroy()
        writeMeta(null)
        set({
          signer,
          pubkey: signer.pubkey,
          method: 'local',
          pendingMnemonicBackup: null,
          authModalOpen: false,
        })
      } finally {
        priv.fill(0)
      }
      return
    }

    // 4. npub1... watch-only
    if (lower.startsWith('npub1')) {
      const decoded = nip19.decode(lower)
      if (decoded.type !== 'npub') throw new Error('Invalid npub')
      const signer = new ReadOnlySigner(decoded.data)
      get().signer?.destroy()
      writeMeta({ method: 'readonly', pubkey: signer.pubkey })
      set({
        signer,
        pubkey: signer.pubkey,
        method: 'readonly',
        pendingMnemonicBackup: null,
        authModalOpen: false,
      })
      return
    }

    // 5. 64-char hex pubkey (watch-only)
    if (isValidHex64(lower)) {
      const signer = new ReadOnlySigner(lower)
      get().signer?.destroy()
      writeMeta({ method: 'readonly', pubkey: signer.pubkey })
      set({
        signer,
        pubkey: signer.pubkey,
        method: 'readonly',
        pendingMnemonicBackup: null,
        authModalOpen: false,
      })
      return
    }

    // 6. Optional hex secret only if explicitly prefixed with hexsec:
    if (lower.startsWith('hexsec:') && isValidHex64(lower.slice(7))) {
      const priv = hexToBytes(lower.slice(7))
      try {
        const signer = new LocalKeySigner(priv)
        get().signer?.destroy()
        writeMeta(null)
        set({
          signer,
          pubkey: signer.pubkey,
          method: 'local',
          pendingMnemonicBackup: null,
          authModalOpen: false,
        })
      } finally {
        priv.fill(0)
      }
      return
    }

    throw new Error(
      'Unrecognized input. Enter an ncryptsec1, 12/24-word recovery phrase, nsec1, npub1, or 64-character hex pubkey.',
    )
  },

  unlockEncryptedVault: async (passphrase: string) => {
    const encrypted = localStorage.getItem(ENCRYPTED_VAULT_KEY)
    if (!encrypted) throw new Error('No saved encrypted vault found in this browser')
    await get().loginWithKeyInput(encrypted, passphrase)
  },

  saveEncryptedVault: (passphrase: string) => {
    const ncryptsec = get().exportNcryptsec(passphrase)
    localStorage.setItem(ENCRYPTED_VAULT_KEY, ncryptsec)
    writeMeta({ method: 'vault', pubkey: get().pubkey || undefined })
    set({ hasEncryptedVault: true })
    return ncryptsec
  },

  clearEncryptedVault: () => {
    localStorage.removeItem(ENCRYPTED_VAULT_KEY)
    set({ hasEncryptedVault: false })
  },

  createNewAccount: () => {
    const mnemonic = createNewMnemonic(128)
    const priv = derivePrivkeyFromMnemonic(mnemonic)
    try {
      const signer = new LocalKeySigner(priv)
      get().signer?.destroy()
      writeMeta(null)
      set({
        signer,
        pubkey: signer.pubkey,
        method: 'local',
        pendingMnemonicBackup: mnemonic,
      })
      return mnemonic
    } finally {
      priv.fill(0)
    }
  },

  confirmAccountBackup: () => {
    set({ pendingMnemonicBackup: null, authModalOpen: false })
  },

  exportNcryptsec: (passphrase: string) => {
    const signer = get().signer
    if (!signer?.exportSecretKey) {
      throw new Error('Encrypted key export is only available for locally unlocked accounts')
    }
    const priv = signer.exportSecretKey()
    try {
      return encryptNcryptsec(priv, passphrase)
    } finally {
      priv.fill(0)
    }
  },

  logout: () => {
    get().signer?.destroy()
    useSettingsStore.getState().setNwcUri('')
    useNostrStore.getState().resetUserState()
    writeMeta(null)
    set({
      signer: null,
      pubkey: null,
      method: null,
      pendingMnemonicBackup: null,
    })
  },
}))
