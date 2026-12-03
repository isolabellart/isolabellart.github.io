const DATABASE = 'postilla-web-group-messages'
const VERSION = 1
const STORE = 'messages'
const MAX_MESSAGES_PER_GROUP = 120

export interface CachedGroupMessage {
  id: string
  senderPubkey: string
  content: string
  createdAt: number
  replyToId?: string
}

interface StoredGroupMessage extends CachedGroupMessage {
  key: string
  ownerPubkey: string
  roomKey: string
}

let databasePromise: Promise<IDBDatabase> | null = null

function roomKey(ownerPubkey: string, relayUrl: string, groupId: string): string {
  return `${ownerPubkey.toLowerCase()}|${relayUrl.replace(/\/$/, '')}|${groupId}`
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser.'))
  }
  if (databasePromise) return databasePromise

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'key' })
        store.createIndex('byRoom', 'roomKey', { unique: false })
        store.createIndex('byOwner', 'ownerPubkey', { unique: false })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      databasePromise = null
      reject(request.error ?? new Error('Unable to open the group message cache.'))
    }
    request.onblocked = () => {
      databasePromise = null
      reject(new Error('The group message cache is being upgraded in another tab.'))
    }
  })
  return databasePromise
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Group message cache request failed.'))
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('Group message cache transaction failed.'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Group message cache transaction aborted.'))
  })
}

export async function loadCachedGroupMessages(
  ownerPubkey: string,
  relayUrl: string,
  groupId: string,
): Promise<CachedGroupMessage[]> {
  const db = await openDatabase()
  const transaction = db.transaction(STORE, 'readonly')
  const done = transactionDone(transaction)
  const records = await requestResult(
    transaction.objectStore(STORE).index('byRoom').getAll(IDBKeyRange.only(roomKey(ownerPubkey, relayUrl, groupId))),
  ) as StoredGroupMessage[]
  await done
  return records
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-MAX_MESSAGES_PER_GROUP)
    .map(({ key: _key, ownerPubkey: _owner, roomKey: _room, ...message }) => message)
}

export async function saveCachedGroupMessage(
  ownerPubkey: string,
  relayUrl: string,
  groupId: string,
  message: CachedGroupMessage,
): Promise<void> {
  const db = await openDatabase()
  const keyForRoom = roomKey(ownerPubkey, relayUrl, groupId)
  const transaction = db.transaction(STORE, 'readwrite')
  const store = transaction.objectStore(STORE)
  store.put({
    ...message,
    key: `${keyForRoom}|${message.id}`,
    ownerPubkey: ownerPubkey.toLowerCase(),
    roomKey: keyForRoom,
  } satisfies StoredGroupMessage)

  const recordsRequest = store.index('byRoom').getAll(IDBKeyRange.only(keyForRoom))
  recordsRequest.onsuccess = () => {
    const records = (recordsRequest.result as StoredGroupMessage[])
      .sort((a, b) => a.createdAt - b.createdAt)
    for (const oldRecord of records.slice(0, Math.max(0, records.length - MAX_MESSAGES_PER_GROUP))) {
      store.delete(oldRecord.key)
    }
  }
  await transactionDone(transaction)
}
