import { useEffect, useRef, useState } from 'react'
import {
  Radio,
  UploadCloud,
  Cpu,
  VolumeX,
  Wallet,
  Shield,
  Languages,
  Type,
  Plus,
  Trash2,
  RotateCcw,
  Copy,
  Check,
  Database,
  Download,
  Upload,
  X,
} from 'lucide-react'
import { useAuthStore } from '../lib/store/useAuthStore'
import { useNostrStore } from '../lib/store/useNostrStore'
import { useSettingsStore, POSTILLA_LANGUAGES, type PostillaLanguage, type PostillaTextSize } from '../lib/store/useSettingsStore'
import { parseNwcUri } from '../lib/nostr/nip57'
import { RelayPreferencesSection } from '../components/RelayPreferencesSection'
import { t } from '../lib/i18n'
import { decryptNwcUri, rememberNwcUri, forgetRememberedNwcUri, DEVICE_NWC_MARKER } from '../lib/crypto/nwcVault'
import {
  broadcastBackupEvents,
  extractMediaUrlsFromEvents,
  fetchUserBackupEvents,
  parseJsonlBackup,
  serializeEventsToJsonl,
  type BackupProgress,
  type ParsedBackupSummary,
} from '../lib/nostr/backup'

export function SettingsPage() {
  const settings = useSettingsStore()
  const relayStatuses = useNostrStore((s) => s.relayStatuses)
  const signer = useAuthStore((s) => s.signer)
  const pubkey = useAuthStore((s) => s.pubkey)
  const hasVault = useAuthStore((s) => s.hasEncryptedVault)
  const exportNcryptsec = useAuthStore((s) => s.exportNcryptsec)
  const clearEncryptedVault = useAuthStore((s) => s.clearEncryptedVault)

  const [newRelay, setNewRelay] = useState('')
  const [newBlossom, setNewBlossom] = useState('')
  const [newMuteTag, setNewMuteTag] = useState('')
  const [newMuteWord, setNewMuteWord] = useState('')
  const [nwcInput, setNwcInput] = useState(settings.nwcUri)
  useEffect(() => { setNwcInput(settings.nwcUri) }, [settings.nwcUri])
  const [nwcStatus, setNwcStatus] = useState<string | null>(null)
  const [legacyNwcPassphrase, setLegacyNwcPassphrase] = useState('')
  const isDeviceNwcSaved = settings.encryptedNwc === DEVICE_NWC_MARKER
  const isLegacyNwcSaved = Boolean(settings.encryptedNwc && !isDeviceNwcSaved)

  const savePersistentNwc = async () => {
    if (!parseNwcUri(nwcInput)) {
      setNwcStatus('Invalid nostr+walletconnect:// URI')
      return
    }
    try {
      await rememberNwcUri(nwcInput)
      settings.setEncryptedNwc(DEVICE_NWC_MARKER)
      settings.setNwcUri(nwcInput)
      setNwcStatus('NWC wallet saved encrypted on this device. It will reconnect after refresh.')
    } catch (error) {
      setNwcStatus(error instanceof Error ? error.message : String(error))
    }
  }

  const migrateLegacyNwc = async () => {
    if (!settings.encryptedNwc || !isLegacyNwcSaved) return
    try {
      const uri = await decryptNwcUri(settings.encryptedNwc, legacyNwcPassphrase)
      if (!parseNwcUri(uri)) throw new Error('The decrypted NWC URI is not valid.')
      await rememberNwcUri(uri)
      settings.setEncryptedNwc(DEVICE_NWC_MARKER)
      settings.setNwcUri(uri)
      setNwcInput(uri)
      setLegacyNwcPassphrase('')
      setNwcStatus('Saved NWC wallet migrated to this device. It will reconnect after refresh.')
    } catch (error) {
      setNwcStatus(error instanceof Error ? error.message : String(error))
    }
  }
  const [exportPass, setExportPass] = useState('')
  const [exported, setExported] = useState<string | null>(null)
  const [exportErr, setExportErr] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)


  const [backupBusy, setBackupBusy] = useState<'export' | 'import' | 'restore' | null>(null)
  const [backupProgress, setBackupProgress] = useState<BackupProgress | null>(null)
  const [backupSummary, setBackupSummary] = useState<ParsedBackupSummary | null>(null)
  const [backupOwner, setBackupOwner] = useState<string | null>(null)
  const [backupFileName, setBackupFileName] = useState('')
  const [backupStatus, setBackupStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const backupFileRef = useRef<HTMLInputElement | null>(null)
  const backupControllerRef = useRef<AbortController | null>(null)

  const saveDownload = (filename: string, content: string, contentType: string) => {
    const url = URL.createObjectURL(new Blob([content], { type: contentType }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1200)
  }

  const exportAccountBackup = async () => {
    if (!pubkey) {
      setBackupStatus({ ok: false, text: t(settings.language, 'backupNoAccount') })
      return
    }
    const readRelays = settings.getReadRelays()
    if (readRelays.length === 0) {
      setBackupStatus({ ok: false, text: t(settings.language, 'backupNoReadRelays') })
      return
    }
    const controller = new AbortController()
    backupControllerRef.current = controller
    setBackupBusy('export')
    setBackupStatus(null)
    setBackupProgress({ phase: 'querying', fetched: 0, published: 0, failed: 0, total: 0 })
    try {
      const events = await fetchUserBackupEvents(pubkey, readRelays, {
        signal: controller.signal, maxPages: 20, pageLimit: 500, onProgress: setBackupProgress,
      })
      if (controller.signal.aborted) {
        setBackupStatus({ ok: false, text: t(settings.language, 'backupCancelled') })
        return
      }
      if (events.length === 0) {
        setBackupStatus({ ok: false, text: t(settings.language, 'backupNoValidEvents') })
        return
      }
      const jsonl = serializeEventsToJsonl(events)
      if (!jsonl) {
        setBackupStatus({ ok: false, text: t(settings.language, 'backupNoValidEvents') })
        return
      }
      const summary = parseJsonlBackup(jsonl, pubkey)
      setBackupSummary(summary)
      setBackupOwner(pubkey.toLowerCase())
      setBackupFileName('')
      const date = new Date().toISOString().slice(0, 10)
      saveDownload(`postilla-backup-${date}.jsonl`, jsonl, 'application/x-ndjson;charset=utf-8')
      setBackupStatus({ ok: true, text: t(settings.language, 'backupExportComplete').replace('{count}', String(summary.validCount)) })
    } catch (error) {
      setBackupStatus({ ok: false, text: error instanceof Error ? error.message : String(error) })
    } finally {
      if (backupControllerRef.current === controller) backupControllerRef.current = null
      setBackupBusy(null)
    }
  }

  const importAccountBackup = async (file: File | null) => {
    if (!file) return
    if (!pubkey) {
      setBackupStatus({ ok: false, text: t(settings.language, 'backupNoAccount') })
      return
    }
    if (file.size > 50 * 1024 * 1024) {
      setBackupStatus({ ok: false, text: t(settings.language, 'backupFileTooLarge') })
      return
    }
    setBackupBusy('import')
    setBackupStatus(null)
    setBackupSummary(null)
    setBackupProgress(null)
    setBackupFileName(file.name)
    try {
      const summary = parseJsonlBackup(await file.text(), pubkey)
      setBackupSummary(summary)
      setBackupOwner(pubkey.toLowerCase())
      setBackupStatus(summary.validCount > 0
        ? { ok: true, text: t(settings.language, 'backupImportReady').replace('{count}', String(summary.validCount)) }
        : { ok: false, text: t(settings.language, 'backupNoValidEvents') })
    } catch (error) {
      setBackupStatus({ ok: false, text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBackupBusy(null)
      if (backupFileRef.current) backupFileRef.current.value = ''
    }
  }

  const restoreAccountBackup = async () => {
    if (!pubkey || !backupSummary || backupSummary.validCount === 0) return
    if (backupOwner !== pubkey.toLowerCase()) {
      setBackupStatus({ ok: false, text: t(settings.language, 'backupSameAccount') })
      return
    }
    const writeRelays = settings.getWriteRelays()
    if (writeRelays.length === 0) {
      setBackupStatus({ ok: false, text: t(settings.language, 'backupNoWriteRelays') })
      return
    }
    const confirmText = t(settings.language, 'backupConfirmRestore')
      .replace('{events}', String(backupSummary.validCount))
      .replace('{relays}', String(writeRelays.length))
    if (!window.confirm(confirmText)) return

    const controller = new AbortController()
    backupControllerRef.current = controller
    setBackupBusy('restore')
    setBackupStatus(null)
    try {
      const result = await broadcastBackupEvents(backupSummary.events, writeRelays, {
        expectedPubkey: pubkey, signal: controller.signal, batchSize: 5, pauseMs: 120, onProgress: setBackupProgress,
      })
      setBackupStatus({
        ok: !result.cancelled && result.failed === 0,
        text: result.cancelled ? t(settings.language, 'backupCancelled') :
          t(settings.language, 'backupRestoreComplete')
            .replace('{published}', String(result.published))
            .replace('{failed}', String(result.failed)),
      })
    } catch (error) {
      setBackupStatus({ ok: false, text: error instanceof Error ? error.message : String(error) })
    } finally {
      if (backupControllerRef.current === controller) backupControllerRef.current = null
      setBackupBusy(null)
    }
  }

  const cancelBackupOperation = () => backupControllerRef.current?.abort()

  const downloadMediaUrlList = () => {
    if (!backupSummary?.events.length) return
    const urls = extractMediaUrlsFromEvents(backupSummary.events)
    if (urls.length === 0) {
      setBackupStatus({ ok: false, text: t(settings.language, 'backupNoMediaUrls') })
      return
    }
    saveDownload('postilla-media-urls.txt', urls.join('\n') + '\n', 'text/plain;charset=utf-8')
    setBackupStatus({ ok: true, text: t(settings.language, 'backupMediaUrlsComplete').replace('{count}', String(urls.length)) })
  }


  return (
    <div className="divide-y divide-[var(--postilla-border)]">
      <div className="px-4 py-3.5">
        <h1 className="font-bold text-lg">{t(settings.language, 'settings')}</h1>
        <p className="text-xs text-[var(--postilla-secondary)]">
          {t(settings.language, 'settingsDescription')}
        </p>
      </div>

      <section className="p-4 space-y-2">
        <h2 className="font-semibold text-sm flex items-center gap-2">
          <Languages className="w-4 h-4 text-[var(--postilla-accent)]" />
          {t(settings.language, 'interfaceLanguage')}
        </h2>
        <select
          value={settings.language}
          onChange={(event) => settings.setLanguage(event.target.value as PostillaLanguage)}
          className="w-full rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-3 py-2 text-sm"
        >
          {POSTILLA_LANGUAGES.map((code) => (
            <option key={code} value={code}>
              {({ en: 'English', de: 'Deutsch', es: 'Español', fr: 'Français', it: 'Italiano', ja: '日本語', ko: '한국어', nl: 'Nederlands', pt: 'Português', ru: 'Русский', zh: '简体中文' } as const)[code]}
            </option>
          ))}
        </select>
        <p className="text-xs text-[var(--postilla-secondary)]">
          The interface language is saved in this browser and used automatically on your next visit.
        </p>
      </section>


      <section className="p-4 space-y-2">
        <h2 className="font-semibold text-sm flex items-center gap-2">
          <Type className="w-4 h-4 text-[var(--postilla-accent)]" />
          {t(settings.language, 'textSize')}
        </h2>
        <select
          aria-label={t(settings.language, 'textSize')}
          value={settings.textSize}
          onChange={(event) => settings.setTextSize(event.target.value as PostillaTextSize)}
          className="w-full rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-3 py-2 text-sm"
        >
          <option value="small">{t(settings.language, 'textSizeSmall')}</option>
          <option value="normal">{t(settings.language, 'textSizeNormal')}</option>
          <option value="large">{t(settings.language, 'textSizeLarge')}</option>
        </select>
        <p className="text-xs text-[var(--postilla-secondary)]">
          {t(settings.language, 'textSizeDescription')}
        </p>
      </section>

      {/* Relays */}
      <section className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-sm flex items-center gap-2">
            <Radio className="w-4 h-4 text-[var(--postilla-accent)]" />
            Nostr Relays
          </h2>
          <button
            onClick={settings.resetRelays}
            className="text-xs text-[var(--postilla-secondary)] hover:text-white flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Reset defaults
          </button>
        </div>

        <div className="space-y-1.5">
          {settings.relays.map((r) => {
            const st = relayStatuses[r.url]
            const dot =
              st === 'connected'
                ? 'bg-emerald-400'
                : st === 'connecting'
                  ? 'bg-amber-400'
                  : 'bg-[#4b4d5a]'
            return (
              <div
                key={r.url}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${dot}`} />
                  <span className="font-mono truncate">{r.url}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => settings.toggleRelayMode(r.url, 'read')}
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                      r.read ? 'bg-[var(--postilla-accent)]/20 text-[var(--postilla-accent)]' : 'bg-[var(--postilla-border)] text-[#7c7a72]'
                    }`}
                  >
                    R
                  </button>
                  <button
                    onClick={() => settings.toggleRelayMode(r.url, 'write')}
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                      r.write ? 'bg-emerald-500/20 text-emerald-300' : 'bg-[var(--postilla-border)] text-[#7c7a72]'
                    }`}
                  >
                    W
                  </button>
                  <button
                    onClick={() => settings.removeRelay(r.url)}
                    className="p-1 text-[#7c7a72] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )
          })}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (settings.addRelay(newRelay)) setNewRelay('')
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={newRelay}
            onChange={(e) => setNewRelay(e.target.value)}
            placeholder="wss://relay.example.com"
            className="flex-1 px-3 py-2 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border-strong)] text-xs font-mono focus:outline-none focus:border-[var(--postilla-accent)]"
          />
          <button
            type="submit"
            className="px-3.5 py-2 rounded-xl bg-[var(--postilla-accent)] hover:bg-[var(--postilla-accent-hover)] text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </form>
      </section>

      {/* Blossom media servers */}
      <section className="p-4 space-y-3">
        <h2 className="font-semibold text-sm flex items-center gap-2">
          <UploadCloud className="w-4 h-4 text-[var(--postilla-accent)]" />
          Blossom Media Servers
        </h2>
        <div className="space-y-1.5">
          {settings.blossomServers.map((url) => (
            <div
              key={url}
              className="flex items-center justify-between px-3 py-2 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] text-xs"
            >
              <span className="font-mono truncate">{url}</span>
              <button
                onClick={() => settings.removeBlossomServer(url)}
                className="p-1 text-[#7c7a72] hover:text-red-400 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (settings.addBlossomServer(newBlossom)) setNewBlossom('')
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={newBlossom}
            onChange={(e) => setNewBlossom(e.target.value)}
            placeholder="https://blossom.example.com"
            className="flex-1 px-3 py-2 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border-strong)] text-xs font-mono focus:outline-none focus:border-[var(--postilla-accent)]"
          />
          <button
            type="submit"
            className="px-3.5 py-2 rounded-xl bg-[var(--postilla-inset)] hover:bg-[#262936] text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </form>
      </section>

      <RelayPreferencesSection />

      {/* NIP-13 Anti-Spam PoW */}
      <section className="p-4 space-y-3">
        <h2 className="font-semibold text-sm flex items-center gap-2">
          <Cpu className="w-4 h-4 text-[var(--postilla-accent)]" />
          NIP-13 Anti-Spam Proof-of-Work
        </h2>
        <p className="text-xs text-[var(--postilla-secondary)]">
          Postilla Relay requires at least 12 bits of PoW on public posts and reactions. Mining
          runs in a background Web Worker.
        </p>

        <div className="space-y-3 p-3 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)]">
          <label className="flex items-center justify-between text-xs">
            <span>Note PoW ({settings.notePowBits} bits)</span>
            <input
              type="checkbox"
              checked={settings.notePowEnabled}
              onChange={(e) => settings.setNotePowEnabled(e.target.checked)}
              className="accent-[var(--postilla-accent)]"
            />
          </label>
          {settings.notePowEnabled && (
            <input
              type="range"
              min={12}
              max={22}
              value={settings.notePowBits}
              onChange={(e) => settings.setNotePowBits(Number(e.target.value))}
              className="w-full accent-[var(--postilla-accent)]"
            />
          )}

          <label className="flex items-center justify-between text-xs pt-2 border-t border-[var(--postilla-border)]">
            <span>Reaction PoW ({settings.reactionPowBits} bits)</span>
            <input
              type="checkbox"
              checked={settings.reactionPowEnabled}
              onChange={(e) => settings.setReactionPowEnabled(e.target.checked)}
              className="accent-[var(--postilla-accent)]"
            />
          </label>
          {settings.reactionPowEnabled && (
            <input
              type="range"
              min={8}
              max={20}
              value={settings.reactionPowBits}
              onChange={(e) => settings.setReactionPowBits(Number(e.target.value))}
              className="w-full accent-[var(--postilla-accent)]"
            />
          )}
        </div>
      </section>

      {/* Lightning NWC */}
      <section className="p-4 space-y-3">
        <h2 className="font-semibold text-sm flex items-center gap-2">
          <Wallet className="w-4 h-4 text-[var(--postilla-accent)]" />
          {t(settings.language, 'lightningWallet')}
        </h2>
        <p className="text-xs text-[var(--postilla-secondary)]">
          Connect your existing Lightning wallet with its NWC connection URI. When remembered, the URI is encrypted locally with a non-extractable browser key and restored after every refresh. It is not uploaded to Postilla or to a relay.
        </p>
        <input
          type="password"
          value={nwcInput}
          onChange={(e) => { setNwcInput(e.target.value); setNwcStatus(null) }}
          placeholder="nostr+walletconnect://…"
          autoComplete="off"
          className="w-full px-3 py-2 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border-strong)] text-xs font-mono focus:outline-none focus:border-[var(--postilla-accent)]"
        />
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => {
              if (!parseNwcUri(nwcInput)) { setNwcStatus('Invalid nostr+walletconnect:// URI'); return }
              settings.setNwcUri(nwcInput)
              setNwcStatus('NWC connected for this browser session.')
            }}
            className="rounded-lg border border-[var(--postilla-border)] px-3 py-2 text-xs"
          >
            {t(settings.language, 'useForSession')}
          </button>
          <button
            onClick={() => void savePersistentNwc()}
            className="rounded-lg bg-[var(--postilla-accent)] px-3 py-2 text-xs font-semibold text-[#1B1916]"
          >
            {t(settings.language, 'rememberOnDevice')}
          </button>
          {isDeviceNwcSaved && (
            <button
              onClick={async () => {
                await forgetRememberedNwcUri()
                settings.setEncryptedNwc(null)
                settings.setNwcUri('')
                setNwcInput('')
                setNwcStatus('Saved NWC wallet removed from this device.')
              }}
              className="rounded-lg border border-red-500/30 px-3 py-2 text-xs text-red-300"
            >
              {t(settings.language, 'forgetWallet')}
            </button>
          )}
          <button
            onClick={() => { settings.setNwcUri(''); setNwcStatus('Active NWC connection cleared from memory.') }}
            className="rounded-lg border border-[var(--postilla-border)] px-3 py-2 text-xs"
          >
            {t(settings.language, 'disconnectSession')}
          </button>
        </div>
        {isLegacyNwcSaved && (
          <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
            <p className="text-xs text-[var(--postilla-secondary)]">
              An older passphrase-protected NWC copy was found. Unlock it once to migrate it to the new persistent browser vault.
            </p>
            <input
              type="password"
              value={legacyNwcPassphrase}
              onChange={(e) => setLegacyNwcPassphrase(e.target.value)}
              placeholder="Old NWC passphrase"
              autoComplete="current-password"
              className="w-full px-3 py-2 rounded-lg bg-[var(--postilla-bg)] border border-[var(--postilla-border-strong)] text-xs"
            />
            <button onClick={() => void migrateLegacyNwc()} className="rounded-lg border border-[var(--postilla-border)] px-3 py-2 text-xs">
              Unlock and migrate
            </button>
          </div>
        )}
        {isDeviceNwcSaved && (
          <p className="text-xs text-emerald-400">
            NWC is remembered on this browser and will be restored after refresh. Browser-profile access and same-origin scripts can still use the unlocked wallet; this is not equivalent to Android's protected keystore.
          </p>
        )}
        {nwcStatus && <p role="status" className="text-xs text-[var(--postilla-accent)]">{nwcStatus}</p>}
      </section>

      {/* Muted Hashtags & Users */}
      <section className="p-4 space-y-3">
        <h2 className="font-semibold text-sm flex items-center gap-2">
          <VolumeX className="w-4 h-4 text-[var(--postilla-accent)]" />
          Muted Words, Hashtags &amp; Users
        </h2>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            settings.muteHashtag(newMuteTag)
            setNewMuteTag('')
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={newMuteTag}
            onChange={(e) => setNewMuteTag(e.target.value)}
            placeholder="Mute #hashtag…"
            className="flex-1 px-3 py-2 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border-strong)] text-xs focus:outline-none focus:border-[var(--postilla-accent)]"
          />
          <button
            type="submit"
            className="px-3.5 py-2 rounded-xl bg-[var(--postilla-inset)] hover:bg-[#262936] text-xs font-semibold cursor-pointer"
          >
            Mute
          </button>
        </form>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            settings.addMutedWord(newMuteWord)
            setNewMuteWord('')
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={newMuteWord}
            onChange={(event) => setNewMuteWord(event.target.value)}
            placeholder={t(settings.language, 'muteWordPlaceholder')}
            maxLength={80}
            className="flex-1 px-3 py-2 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border-strong)] text-xs focus:outline-none focus:border-[var(--postilla-accent)]"
          />
          <button type="submit" className="px-3.5 py-2 rounded-xl bg-[var(--postilla-inset)] text-xs font-semibold cursor-pointer">
            {t(settings.language, 'muteWordAction')}
          </button>
        </form>
        {settings.mutedWords.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {settings.mutedWords.map((word) => (
              <button
                key={word}
                onClick={() => settings.removeMutedWord(word)}
                className="px-2.5 py-1 rounded-full bg-[var(--postilla-surface)] border border-[var(--postilla-border)] text-xs text-[var(--postilla-secondary)] hover:border-red-400 cursor-pointer"
                title={t(settings.language, 'removeMuteWord')}
              >
                {word} ×
              </button>
            ))}
          </div>
        )}

        {settings.mutedHashtags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {settings.mutedHashtags.map((tag) => (
              <button
                key={tag}
                onClick={() => settings.unmuteHashtag(tag)}
                className="px-2.5 py-1 rounded-full bg-[#1a1c24] border border-[#2d3040] text-xs text-[var(--postilla-secondary)] hover:border-red-400 cursor-pointer"
              >
                #{tag} ×
              </button>
            ))}
          </div>
        )}
        {settings.mutedPubkeys.length > 0 && (
          <div className="space-y-1">
            {settings.mutedPubkeys.map((pk) => (
              <div
                key={pk}
                className="flex items-center justify-between text-xs px-3 py-1.5 rounded-lg bg-[var(--postilla-surface)]"
              >
                <span className="font-mono text-[var(--postilla-secondary)]">{pk.slice(0, 20)}…</span>
                <button
                  onClick={() => settings.unmutePubkey(pk)}
                  className="text-red-300 hover:underline cursor-pointer"
                >
                  Unmute
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Local, verified JSONL event archive */}
      <section id="settings-backup" className="p-4 space-y-3">
        <h2 className="font-semibold text-sm flex items-center gap-2">
          <Database className="w-4 h-4 text-[var(--postilla-accent)]" />
          {t(settings.language, 'backupTitle')}
          {backupSummary && <span className="ml-auto rounded-full border border-[var(--postilla-border)] bg-[var(--postilla-surface)] px-2 py-0.5 text-[10px] text-[var(--postilla-secondary)]">{backupSummary.validCount} {t(settings.language, 'backupValidEvents').toLowerCase()}</span>}
        </h2>
        <p className="text-xs text-[var(--postilla-secondary)]">{t(settings.language, 'backupDescription')}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <button type="button" onClick={() => void exportAccountBackup()} disabled={backupBusy !== null || !pubkey}
            className="flex items-center justify-center gap-2 rounded-xl bg-[var(--postilla-accent)] px-3 py-2.5 text-xs font-semibold text-[#1B1916] disabled:opacity-50">
            {backupBusy === 'export' ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#1B1916]/30 border-t-[#1B1916]" /> : <Download className="h-3.5 w-3.5" />}
            {backupBusy === 'export' ? t(settings.language, 'backupExporting') : t(settings.language, 'backupExport')}
          </button>
          <button type="button" onClick={() => backupFileRef.current?.click()} disabled={backupBusy !== null || !pubkey}
            className="flex items-center justify-center gap-2 rounded-xl border border-[var(--postilla-border-strong)] bg-[var(--postilla-surface)] px-3 py-2.5 text-xs font-medium text-[var(--postilla-text)] disabled:opacity-50">
            <Upload className="h-3.5 w-3.5" /> {t(settings.language, 'backupImport')}
          </button>
          <input ref={backupFileRef} type="file" accept=".jsonl,.ndjson,application/x-ndjson,application/json" className="hidden"
            onChange={(event) => void importAccountBackup(event.target.files?.[0] ?? null)} />
        </div>
        <div className="rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] p-3 space-y-2">
          <p className="text-[11px] leading-relaxed text-[var(--postilla-secondary)]">{t(settings.language, 'backupWarning')}</p>
          <p className="text-[10px] text-[var(--postilla-secondary)]">{t(settings.language, 'backupFileLimit')}</p>
          {backupFileName && <p className="truncate text-[11px] font-mono text-[var(--postilla-text)]">{backupFileName}</p>}
        </div>
        {backupSummary && (
          <div className="rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] p-3 space-y-2">
            <div className="text-xs font-semibold">{t(settings.language, 'backupPreview')}</div>
            <div className="grid grid-cols-2 gap-2">
              {[
                [t(settings.language, 'backupValidEvents'), backupSummary.validCount],
                [t(settings.language, 'backupInvalidSignatures'), backupSummary.invalidSignatureCount],
                [t(settings.language, 'backupForeignAuthors'), backupSummary.foreignAuthorCount],
                [t(settings.language, 'backupMalformedLines'), backupSummary.malformedLineCount],
                [t(settings.language, 'backupDuplicates'), backupSummary.duplicateCount],
                [t(settings.language, 'backupMediaCount'), backupSummary.mediaUrls.length],
              ].map(([label, count]) => (
                <div key={label} className="rounded-lg bg-[var(--postilla-bg)] px-2.5 py-2">
                  <div className="text-[10px] text-[var(--postilla-secondary)]">{label}</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums">{count}</div>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={downloadMediaUrlList} disabled={backupSummary.mediaUrls.length === 0}
                className="flex items-center gap-1.5 rounded-lg border border-[var(--postilla-border)] px-3 py-2 text-[11px] disabled:opacity-40">
                <Download className="h-3.5 w-3.5" /> {t(settings.language, 'backupMediaUrls')}
              </button>
              <button type="button" onClick={() => void restoreAccountBackup()}
                disabled={backupBusy !== null || backupSummary.validCount === 0 || backupOwner !== pubkey?.toLowerCase()}
                className="flex items-center gap-1.5 rounded-lg bg-[var(--postilla-inset)] px-3 py-2 text-[11px] font-semibold text-[var(--postilla-text)] disabled:opacity-40">
                {backupBusy === 'restore' ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[var(--postilla-text)]/30 border-t-[var(--postilla-text)]" /> : <Upload className="h-3.5 w-3.5" />}
                {backupBusy === 'restore' ? t(settings.language, 'backupRestoring') : t(settings.language, 'backupRestore')}
              </button>
            </div>
          </div>
        )}
        {backupProgress && backupBusy !== null && (
          <div className="space-y-2 rounded-xl border border-[var(--postilla-border)] bg-[var(--postilla-surface)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--postilla-secondary)]">{backupProgress.message || backupProgress.phase}</span>
              <button type="button" onClick={cancelBackupOperation} className="flex shrink-0 items-center gap-1 text-[10px] text-red-300"><X className="h-3 w-3" /> {t(settings.language, 'backupCancel')}</button>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--postilla-bg)]">
              <div className="h-full rounded-full bg-[var(--postilla-accent)] transition-all"
                style={{ width: backupProgress.total > 0
                  ? `${Math.min(100, (backupProgress.phase === 'publishing' ? backupProgress.published : backupProgress.fetched) / backupProgress.total * 100)}%`
                  : '12%' }} />
            </div>
          </div>
        )}
        {backupStatus && <p role="status" className={`rounded-lg border p-2.5 text-[11px] ${backupStatus.ok ? 'border-emerald-500/25 text-emerald-300' : 'border-red-500/25 text-red-300'}`}>{backupStatus.text}</p>}
      </section>

      {/* Privacy & Key Backup */}
      <section className="p-4 space-y-3">
        <h2 className="font-semibold text-sm flex items-center gap-2">
          <Shield className="w-4 h-4 text-[var(--postilla-accent)]" />
          Privacy &amp; Key Backup
        </h2>

        <label className="flex items-center justify-between text-xs p-3 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] cursor-pointer">
          <div>
            <div className="font-medium text-white">Anti-spam filter in Explore</div>
            <div className="text-[var(--postilla-secondary)]">
              Filters bot floods, invisible-char spam, hashtag/mention stuffing, and scam links.
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.spamFilterEnabled}
            onChange={(e) => settings.setSpamFilterEnabled(e.target.checked)}
            className="accent-[var(--postilla-accent)]"
          />
        </label>

        <label className="flex items-center justify-between text-xs p-3 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] cursor-pointer">
          <div>
            <div className="font-medium text-white">Hide stray replies in Explore</div>
            <div className="text-[var(--postilla-secondary)]">
              Show top-level notes in Explore instead of out-of-context reply spam.
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.hideRepliesInExplore}
            onChange={(e) => settings.setHideRepliesInExplore(e.target.checked)}
            className="accent-[var(--postilla-accent)]"
          />
        </label>

        <label className="flex items-center justify-between text-xs p-3 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] cursor-pointer">
          <div>
            <div className="font-medium text-white">Strict PoW-only Explore (12+ bits)</div>
            <div className="text-[var(--postilla-secondary)]">
              Only show notes in Explore with verified NIP-13 Proof-of-Work (zero bot spam).
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.requirePowInExplore}
            onChange={(e) => settings.setRequirePowInExplore(e.target.checked)}
            className="accent-[var(--postilla-accent)]"
          />
        </label>

        <label className="flex items-center justify-between text-xs p-3 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] cursor-pointer">
          <div className="pr-3">
            <div className="font-medium text-white">{t(settings.language, 'storyViewReceipts')}</div>
            <div className="text-[var(--postilla-secondary)]">{t(settings.language, 'storyViewReceiptsDescription')}</div>
          </div>
          <input
            type="checkbox"
            checked={settings.storyViewReceiptsEnabled}
            onChange={(e) => settings.setStoryViewReceiptsEnabled(e.target.checked)}
            className="accent-[var(--postilla-accent)]"
          />
        </label>

        <label className="flex items-center justify-between text-xs p-3 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] cursor-pointer">
          <div>
            <div className="font-medium text-white">Auto-load external images in DMs</div>
            <div className="text-[var(--postilla-secondary)]">
              Keep OFF to prevent strangers from learning your IP address in DMs.
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.dmAutoLoadMedia}
            onChange={(e) => settings.setDmAutoLoadMedia(e.target.checked)}
            className="accent-[var(--postilla-accent)]"
          />
        </label>

        {signer?.exportSecretKey && (
          <div className="p-3.5 rounded-xl bg-[var(--postilla-surface)] border border-[var(--postilla-border)] space-y-2.5">
            <div className="text-xs font-semibold">Export NIP-49 Encrypted Key (ncryptsec1)</div>
            <div className="flex gap-2">
              <input
                type="password"
                value={exportPass}
                onChange={(e) => setExportPass(e.target.value)}
                placeholder="Passphrase (min 4 chars)"
                className="flex-1 px-3 py-2 rounded-lg bg-[var(--postilla-bg)] border border-[var(--postilla-border-strong)] text-xs"
              />
              <button
                onClick={() => {
                  setExportErr(null)
                  try {
                    setExported(exportNcryptsec(exportPass))
                  } catch (e) {
                    setExportErr(e instanceof Error ? e.message : String(e))
                  }
                }}
                className="px-3 py-2 rounded-lg bg-[var(--postilla-accent)] text-xs font-semibold cursor-pointer"
              >
                Encrypt
              </button>
            </div>
            {exportErr && <p className="text-xs text-red-400">{exportErr}</p>}
            {exported && (
              <div className="flex items-center gap-2">
                <code className="flex-1 text-[11px] text-emerald-300 truncate bg-[var(--postilla-bg)] px-2 py-1 rounded">
                  {exported}
                </code>
                <button
                  onClick={async () => {
                    await navigator.clipboard.writeText(exported)
                    setCopied(true)
                    setTimeout(() => setCopied(false), 1800)
                  }}
                  className="px-2.5 py-1 rounded bg-[var(--postilla-inset)] text-xs flex items-center gap-1 cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
          </div>
        )}

        {hasVault && (
          <button
            onClick={clearEncryptedVault}
            className="text-xs text-red-300 hover:underline cursor-pointer"
          >
            Remove saved encrypted browser vault
          </button>
        )}
      </section>
    </div>
  )
}
