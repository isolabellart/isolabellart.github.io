import { describe, expect, it } from 'vitest'
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  type UnsignedEvent,
} from 'nostr-tools/pure'
import * as nip44 from 'nostr-tools/nip44'
import { createGiftWrappedDm, unwrapGiftWrap } from './nip17'
import { LocalKeySigner } from './signer'

async function createTestWrap(
  sender: LocalKeySigner,
  actualRecipient: string,
  outerRecipient: string,
  rumorRecipient: string,
  options: { rumorPubkey?: string; rumorId?: string } = {},
) {
  const rumor: UnsignedEvent = {
    kind: 14,
    pubkey: options.rumorPubkey ?? sender.pubkey,
    created_at: 1_700_000_000,
    tags: [['p', rumorRecipient]],
    content: 'Test private message',
  }
  const computedId = getEventHash(rumor)
  const rumorPayload = {
    ...rumor,
    id: options.rumorId ?? computedId,
  }
  const encryptedRumor = await sender.nip44Encrypt(actualRecipient, JSON.stringify(rumorPayload))
  const seal = await sender.signEvent({
    kind: 13,
    created_at: 1_699_999_900,
    tags: [],
    content: encryptedRumor,
  })

  const ephemeralSecret = generateSecretKey()
  try {
    const conversationKey = nip44.v2.utils.getConversationKey(ephemeralSecret, actualRecipient)
    const encryptedSeal = nip44.v2.encrypt(JSON.stringify(seal), conversationKey)
    return finalizeEvent(
      {
        kind: 1059,
        created_at: 1_699_999_800,
        tags: [['p', outerRecipient]],
        content: encryptedSeal,
      },
      ephemeralSecret,
    )
  } finally {
    ephemeralSecret.fill(0)
  }
}

describe('NIP-17 gift-wrap verification', () => {
  it('unwraps incoming messages and the sender self-copy', async () => {
    const sender = new LocalKeySigner(generateSecretKey())
    const recipient = new LocalKeySigner(generateSecretKey())
    try {
      const { recipientWrap, selfWrap } = await createGiftWrappedDm(
        sender,
        recipient.pubkey,
        'Hello from Postilla',
      )

      await expect(unwrapGiftWrap(recipientWrap, recipient)).resolves.toMatchObject({
        senderPubkey: sender.pubkey,
        recipientPubkey: recipient.pubkey,
        peerPubkey: sender.pubkey,
        content: 'Hello from Postilla',
        sealVerified: true,
      })
      await expect(unwrapGiftWrap(selfWrap, sender)).resolves.toMatchObject({
        senderPubkey: sender.pubkey,
        recipientPubkey: recipient.pubkey,
        peerPubkey: recipient.pubkey,
        content: 'Hello from Postilla',
        sealVerified: true,
      })
    } finally {
      sender.destroy()
      recipient.destroy()
    }
  })

  it('rejects a wrap whose outer p tag does not address the decrypting account', async () => {
    const sender = new LocalKeySigner(generateSecretKey())
    const recipient = new LocalKeySigner(generateSecretKey())
    const other = new LocalKeySigner(generateSecretKey())
    try {
      const wrap = await createTestWrap(sender, recipient.pubkey, other.pubkey, recipient.pubkey)
      await expect(unwrapGiftWrap(wrap, recipient)).resolves.toBeNull()
    } finally {
      sender.destroy()
      recipient.destroy()
      other.destroy()
    }
  })

  it('rejects a rumor that does not address the recipient', async () => {
    const sender = new LocalKeySigner(generateSecretKey())
    const recipient = new LocalKeySigner(generateSecretKey())
    const other = new LocalKeySigner(generateSecretKey())
    try {
      const wrap = await createTestWrap(sender, recipient.pubkey, recipient.pubkey, other.pubkey)
      await expect(unwrapGiftWrap(wrap, recipient)).resolves.toBeNull()
    } finally {
      sender.destroy()
      recipient.destroy()
      other.destroy()
    }
  })

  it('rejects a rumor whose declared ID does not match its event hash', async () => {
    const sender = new LocalKeySigner(generateSecretKey())
    const recipient = new LocalKeySigner(generateSecretKey())
    try {
      const wrap = await createTestWrap(
        sender,
        recipient.pubkey,
        recipient.pubkey,
        recipient.pubkey,
        { rumorId: 'f'.repeat(64) },
      )
      await expect(unwrapGiftWrap(wrap, recipient)).resolves.toBeNull()
    } finally {
      sender.destroy()
      recipient.destroy()
    }
  })

  it('rejects a rumor author that does not match its seal signer', async () => {
    const sender = new LocalKeySigner(generateSecretKey())
    const recipient = new LocalKeySigner(generateSecretKey())
    const other = new LocalKeySigner(generateSecretKey())
    try {
      const wrap = await createTestWrap(
        sender,
        recipient.pubkey,
        recipient.pubkey,
        recipient.pubkey,
        { rumorPubkey: other.pubkey },
      )
      await expect(unwrapGiftWrap(wrap, recipient)).resolves.toBeNull()
    } finally {
      sender.destroy()
      recipient.destroy()
      other.destroy()
    }
  })
})
