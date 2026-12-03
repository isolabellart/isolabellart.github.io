const DB_NAME = 'postilla-web-device-vault'
const DB_VERSION = 1
const KEY_STORE = 'keys'
const VALUE_STORE = 'values'
const KEY_ID = 'device-aes-gcm-v1'
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

interface EncryptedRecord {
  version: 1
  iv: string
  ciphertext: string
}

let databasePromise: Promise<IDBDatabase> | null = null
let deviceKeyPromise: Promise<CryptoKey> | null = null

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Persistent secure storage is not available in this browser.'))
  }
  if (databasePromise) return databasePromise

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(KEY_STORE)) database.createObjectStore(KEY_STORE)
      if (!database.objectStoreNames.contains(VALUE_STORE)) database.createObjectStore(VALUE_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      databasePromise = null
      reject(request.error ?? new Error('Unable to open the browser vault.'))
    }
    request.onblocked = () => {
      databasePromise = null
      reject(new Error('The browser vault is being upgraded in another tab. Close other Postilla tabs and try again.'))
    }
  })
  return databasePromise
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Browser storage request failed.'))
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Browser storage transaction failed.'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Browser storage transaction was aborted.'))
  })
}

async function getDeviceKey(database: IDBDatabase): Promise<CryptoKey> {
  if (deviceKeyPromise) return deviceKeyPromise
  deviceKeyPromise = (async () => {
    const read = database.transaction(KEY_STORE, 'readonly')
    const readDone = transactionDone(read)
    const existing = await requestResult(read.objectStore(KEY_STORE).get(KEY_ID)) as CryptoKey | undefined
    await readDone
    if (existing) return existing

    const generated = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )

    // Serialize key creation across tabs. A second tab may have generated its
    // own candidate after the initial read; re-check inside the readwrite
    // transaction and never overwrite an already-created device key.
    const write = database.transaction(KEY_STORE, 'readwrite')
    const writeDone = transactionDone(write)
    const store = write.objectStore(KEY_STORE)
    let selectedKey: CryptoKey | undefined

    try {
      await new Promise<void>((resolve, reject) => {
        const lookup = store.get(KEY_ID)
        lookup.onsuccess = () => {
          const stored = lookup.result as CryptoKey | undefined
          if (stored) {
            selectedKey = stored
            resolve()
            return
          }
          const insert = store.add(generated, KEY_ID)
          insert.onsuccess = () => {
            selectedKey = generated
            resolve()
          }
          insert.onerror = () => reject(insert.error ?? new Error('Unable to store the browser vault key.'))
        }
        lookup.onerror = () => reject(lookup.error ?? new Error('Unable to read the browser vault key.'))
      })
      await writeDone
    } catch (error) {
      try { await writeDone } catch { /* transaction already failed */ }
      throw error
    }

    if (!selectedKey) throw new Error('The browser vault key could not be initialized.')
    return selectedKey
  })()
  try {
    return await deviceKeyPromise
  } catch (error) {
    deviceKeyPromise = null
    throw error
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

/**
 * Stores a secret encrypted with a non-extractable, browser-generated AES-GCM key.
 * The key and ciphertext remain on this browser profile; neither is sent to Postilla
 * or to a relay. This protects against casual storage inspection, not same-origin XSS.
 */
export async function saveDeviceSecret(id: string, value: string): Promise<void> {
  if (!id.trim()) throw new Error('A secure-storage key is required.')
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto is unavailable. Use Postilla over HTTPS in a modern browser.')

  const database = await openDatabase()
  const key = await getDeviceKey(database)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(value),
  )
  const record: EncryptedRecord = {
    version: 1,
    iv: encodeBase64(iv),
    ciphertext: encodeBase64(new Uint8Array(encrypted)),
  }
  const transaction = database.transaction(VALUE_STORE, 'readwrite')
  transaction.objectStore(VALUE_STORE).put(record, id)
  await transactionDone(transaction)
}

export async function loadDeviceSecret(id: string): Promise<string | null> {
  const database = await openDatabase()
  const read = database.transaction(VALUE_STORE, 'readonly')
  const readDone = transactionDone(read)
  const record = await requestResult(read.objectStore(VALUE_STORE).get(id)) as EncryptedRecord | undefined
  await readDone
  if (!record) return null
  if (record.version !== 1 || typeof record.iv !== 'string' || typeof record.ciphertext !== 'string') {
    throw new Error('The saved browser secret has an unsupported format.')
  }

  const key = await getDeviceKey(database)
  try {
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(decodeBase64(record.iv)) },
      key,
      toArrayBuffer(decodeBase64(record.ciphertext)),
    )
    return decoder.decode(decrypted)
  } catch {
    throw new Error('Unable to unlock the saved secret on this browser profile.')
  }
}

export async function removeDeviceSecret(id: string): Promise<void> {
  const database = await openDatabase()
  const transaction = database.transaction(VALUE_STORE, 'readwrite')
  transaction.objectStore(VALUE_STORE).delete(id)
  await transactionDone(transaction)
}
