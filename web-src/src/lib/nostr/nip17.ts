import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  verifyEvent,
  type Event,
  type UnsignedEvent,
} from 'nostr-tools/pure'
import * as nip44 from 'nostr-tools/nip44'
import type { FireWispSigner } from './signer'

export const KIND_DM_RUMOR = 14
export const KIND_SEAL = 13
export const KIND_GIFT_WRAP = 1059
export const KIND_DM_RELAYS = 10050

export interface DecryptedDm {
  id: string
  wrapId: string
  senderPubkey: string
  recipientPubkey: string
  peerPubkey: string
  kind: number
  tags: string[][]
  content: string
  createdAt: number
  sealVerified: true
}

function randomPastTimestamp(): number {
  const now = Math.floor(Date.now() / 1000)
  // Random jitter up to 2 days in the past per NIP-59 metadata protection
  const jitter = Math.floor(Math.random() * 172800)
  return now - jitter
}

/**
 * Unwraps a NIP-59/NIP-17 gift wrap (kind 1059) with STRICT seal authentication:
 * 1. Verifies gift-wrap signature.
 * 2. Decrypts seal (kind 13) and verifies seal signature & kind === 13.
 * 3. Decrypts rumor (kind 14) and REQUIRES `rumor.pubkey === seal.pubkey` (prevents author spoofing,
 *    matching Postilla Android #675).
 */
export async function unwrapGiftWrap(
  wrap: Event,
  signer: FireWispSigner,
): Promise<DecryptedDm | null> {
  if (wrap.kind !== KIND_GIFT_WRAP) return null
  if (!verifyEvent(wrap)) return null

  const sealJson = await signer.nip44Decrypt(wrap.pubkey, wrap.content)
  let seal: Event
  try {
    seal = JSON.parse(sealJson) as Event
  } catch {
    return null
  }

  if (seal.kind !== KIND_SEAL) return null
  if (!verifyEvent(seal)) return null

  const rumorJson = await signer.nip44Decrypt(seal.pubkey, seal.content)
  let rumor: UnsignedEvent & { id?: string }
  try {
    rumor = JSON.parse(rumorJson) as UnsignedEvent & { id?: string }
  } catch {
    return null
  }

  if (rumor.kind !== KIND_DM_RUMOR && rumor.kind !== 1417) return null

  // CRITICAL: Bind rumor author strictly to the authenticated seal signer.
  if (
    !rumor.pubkey ||
    rumor.pubkey.toLowerCase() !== seal.pubkey.toLowerCase()
  ) {
    return null
  }

  const myPubkey = signer.pubkey.toLowerCase()
  const wrapRecipients = wrap.tags
    .filter((tag) => tag[0] === 'p' && tag[1])
    .map((tag) => tag[1].toLowerCase())
  if (!wrapRecipients.includes(myPubkey)) return null

  const computedRumorId = getEventHash(rumor)
  if (rumor.id && rumor.id.toLowerCase() !== computedRumorId) return null

  const rumorRecipients = (rumor.tags ?? [])
    .filter((tag) => tag[0] === 'p' && tag[1] && /^[0-9a-f]{64}$/i.test(tag[1]))
    .map((tag) => tag[1].toLowerCase())
  if (rumorRecipients.length === 0) return null

  if (rumor.kind === 1417) {
    const pTags = (rumor.tags ?? []).filter((tag) => tag[0] === 'p')
    const eTags = (rumor.tags ?? []).filter((tag) => tag[0] === 'e')
    if (
      rumor.content !== '' ||
      pTags.length !== 1 ||
      eTags.length === 0 ||
      eTags.length > 30 ||
      (rumor.tags ?? []).some((tag) => tag[0] !== 'p' && tag[0] !== 'e') ||
      eTags.some((tag) => !/^[0-9a-f]{64}$/i.test(tag[1] ?? '')) ||
      new Set(eTags.map((tag) => tag[1].toLowerCase())).size !== eTags.length
    ) return null
  }

  const sender = seal.pubkey.toLowerCase()
  // Incoming rumors must explicitly address this account. A sender's self-copy
  // is wrapped to the sender, while its rumor still addresses the remote peer.
  if (sender !== myPubkey && !rumorRecipients.includes(myPubkey)) return null

  const recipientPubkey = sender === myPubkey
    ? rumorRecipients.find((recipient) => recipient !== myPubkey) ?? myPubkey
    : myPubkey
  const peerPubkey = sender === myPubkey ? recipientPubkey : sender

  return {
    id: computedRumorId,
    wrapId: wrap.id,
    senderPubkey: sender,
    recipientPubkey,
    peerPubkey,
    kind: rumor.kind,
    tags: (rumor.tags ?? []).map((tag) => [...tag]),
    content: rumor.content || '',
    createdAt: rumor.created_at,
    sealVerified: true,
  }
}

/**
 * Wraps an arbitrary NIP-17 private rumor into a recipient gift wrap and a
 * sender self-copy. The same authenticated NIP-44 seal / NIP-59 path is used
 * for normal DMs and private Story view receipts.
 */
export async function createGiftWrappedRumorPair(
  signer: FireWispSigner,
  recipientPubkey: string,
  rumorKind: number,
  tags: string[][],
  content: string,
): Promise<{ recipientWrap: Event; selfWrap: Event; rumorId: string }> {
  const sender = signer.pubkey.toLowerCase()
  const recipient = recipientPubkey.toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(recipient)) throw new Error('Invalid NIP-17 recipient public key')
  const rumor: UnsignedEvent = {
    kind: rumorKind,
    pubkey: sender,
    created_at: Math.floor(Date.now() / 1000),
    tags: tags.map((tag) => [...tag]),
    content,
  }
  const rumorId = getEventHash(rumor)
  const rumorStr = JSON.stringify({ ...rumor, id: rumorId })
  const makeWrapFor = async (targetPubkey: string): Promise<Event> => {
    const encryptedRumor = await signer.nip44Encrypt(targetPubkey, rumorStr)
    const seal = await signer.signEvent({
      kind: KIND_SEAL,
      created_at: randomPastTimestamp(),
      tags: [],
      content: encryptedRumor,
    })
    const ephemeralSk = generateSecretKey()
    try {
      const convKey = nip44.v2.utils.getConversationKey(ephemeralSk, targetPubkey)
      const encryptedSeal = nip44.v2.encrypt(JSON.stringify(seal), convKey)
      return finalizeEvent({
        kind: KIND_GIFT_WRAP,
        created_at: randomPastTimestamp(),
        tags: [['p', targetPubkey]],
        content: encryptedSeal,
      }, ephemeralSk)
    } finally {
      ephemeralSk.fill(0)
    }
  }
  return {
    recipientWrap: await makeWrapFor(recipient),
    selfWrap: await makeWrapFor(sender),
    rumorId,
  }
}

export async function createGiftWrappedDm(
  signer: FireWispSigner,
  recipientPubkey: string,
  plaintext: string,
): Promise<{ recipientWrap: Event; selfWrap: Event; dm: DecryptedDm }> {
  const recipient = recipientPubkey.toLowerCase()
  const { recipientWrap, selfWrap, rumorId } = await createGiftWrappedRumorPair(
    signer, recipient, KIND_DM_RUMOR, [['p', recipient]], plaintext,
  )
  return {
    recipientWrap,
    selfWrap,
    dm: {
      id: rumorId,
      wrapId: selfWrap.id,
      senderPubkey: signer.pubkey.toLowerCase(),
      recipientPubkey: recipient,
      peerPubkey: recipient,
      kind: KIND_DM_RUMOR,
      tags: [['p', recipient]],
      content: plaintext,
      createdAt: Math.floor(Date.now() / 1000),
      sealVerified: true,
    },
  }
}
