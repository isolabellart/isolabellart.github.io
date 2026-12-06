import { bytesToHex } from 'nostr-tools/utils'
import type { FireWispSigner } from './signer'
import {
  MAX_BLOSSOM_UPLOAD_BYTES,
  DEFAULT_BLOSSOM_FALLBACK,
  DEFAULT_BLOSSOM_PRIMARY,
} from '../constants'
import { sanitizeBlossomUrl, sanitizeHttpUrl } from '../sanitize'

export const KIND_BLOSSOM_AUTH = 24242
export const KIND_BLOSSOM_SERVER_LIST = 10063

export interface BlossomUploadResult {
  url: string
  sha256: string
  size: number
  type: string
  server: string
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  // Pass an ArrayBuffer copy so WebCrypto accepts it across strict TS DOM/Node types.
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer)
  return bytesToHex(new Uint8Array(digest))
}

/**
 * Builds a BUD-11 authorization header (`Nostr <base64-json>`).
 * Uses `t=media` for `/media` (BUD-05) and `t=upload` for `/upload` (BUD-02),
 * matching Postilla Android #104.
 */
export async function buildBlossomAuthHeader(
  signer: FireWispSigner,
  action: 'upload' | 'media' | 'delete',
  fileSha256: string,
  description = 'Postilla media upload',
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const signed = await signer.signEvent({
    kind: KIND_BLOSSOM_AUTH,
    created_at: now,
    content: description,
    tags: [
      ['t', action],
      ['x', fileSha256],
      ['expiration', String(now + 300)],
    ],
  })
  const json = JSON.stringify(signed)
  const encoded = btoa(unescape(encodeURIComponent(json)))
  return `Nostr ${encoded}`
}

export function buildCandidateServers(userServers: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of [...userServers, DEFAULT_BLOSSOM_PRIMARY, DEFAULT_BLOSSOM_FALLBACK]) {
    const clean = sanitizeBlossomUrl(raw)
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

/**
 * Re-encodes supported static raster images in the browser so camera EXIF/GPS
 * metadata is not sent to Blossom. Animated WebP and unsupported formats are
 * left untouched; decode failures fall back to the original file.
 */
export async function stripImageExifClientSide(
  file: File | Blob,
  mimeType: string,
): Promise<{ blob: Blob; mimeType: string }> {
  const cleanMime = mimeType.toLowerCase().split(';')[0].trim()
  if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(cleanMime)) {
    return { blob: file, mimeType }
  }
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return { blob: file, mimeType }
  }

  if (cleanMime === 'image/webp') {
    try {
      const header = new Uint8Array(await file.slice(0, 4096).arrayBuffer())
      const riff = header.length >= 16 &&
        header[0] === 0x52 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x46 &&
        header[8] === 0x57 && header[9] === 0x45 && header[10] === 0x42 && header[11] === 0x50
      if (riff) {
        for (let i = 12; i + 4 <= header.length; i++) {
          if (header[i] === 0x41 && header[i + 1] === 0x4e && header[i + 2] === 0x49 && header[i + 3] === 0x4d) {
            return { blob: file, mimeType }
          }
        }
      }
    } catch {
      return { blob: file, mimeType }
    }
  }

  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(file)
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 40_000_000) {
      return { blob: file, mimeType }
    }
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    if (!context) return { blob: file, mimeType }
    context.drawImage(bitmap, 0, 0)

    const outputMime = cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime
    const qualities: Array<number | undefined> =
      outputMime === 'image/jpeg' || outputMime === 'image/webp'
        ? [0.92, 0.84, 0.72]
        : [undefined]

    for (const quality of qualities) {
      const stripped = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((result) => resolve(result), outputMime, quality)
      })
      if (stripped && stripped.size > 0 && stripped.size <= MAX_BLOSSOM_UPLOAD_BYTES) {
        return { blob: stripped, mimeType: outputMime }
      }
    }
  } catch {
    // Preserve user media when browser decoding or canvas export is unavailable.
  } finally {
    bitmap?.close()
  }
  return { blob: file, mimeType }
}

export async function uploadToBlossom(
  file: File | Blob,
  mimeType: string,
  signer: FireWispSigner,
  userServers: string[] = [],
  fetchImpl: typeof fetch = fetch,
): Promise<BlossomUploadResult> {
  if (file.size === 0) throw new Error('File is empty')
  if (file.size > MAX_BLOSSOM_UPLOAD_BYTES) {
    throw new Error('File exceeds the 10 MB upload limit')
  }

  const prepared = await stripImageExifClientSide(file, mimeType)
  const uploadBlob = prepared.blob
  const uploadMimeType = prepared.mimeType
  if (uploadBlob.size > MAX_BLOSSOM_UPLOAD_BYTES) {
    throw new Error('File exceeds the 10 MB upload limit after image privacy processing')
  }
  const buffer = await uploadBlob.arrayBuffer()
  const hash = await sha256Hex(buffer)
  const candidates = buildCandidateServers(userServers)
  const isMediaEndpointEligible = uploadMimeType.startsWith('image/') || uploadMimeType.startsWith('video/')

  let lastError: Error = new Error('No Blossom servers available')

  for (const server of candidates) {
    // Try BUD-05 /media first for images/videos (strips EXIF on firewisp.blossom.rtard.de),
    // then fall back to BUD-02 /upload.
    const endpoints: Array<{ path: '/media' | '/upload'; action: 'media' | 'upload' }> =
      isMediaEndpointEligible
        ? [
            { path: '/media', action: 'media' },
            { path: '/upload', action: 'upload' },
          ]
        : [{ path: '/upload', action: 'upload' }]

    for (const ep of endpoints) {
      try {
        const auth = await buildBlossomAuthHeader(signer, ep.action, hash)
        const resp = await fetchImpl(`${server}${ep.path}`, {
          method: 'PUT',
          headers: {
            Authorization: auth,
            'Content-Type': uploadMimeType || 'application/octet-stream',
          },
          body: buffer,
        })
        if (!resp.ok) {
          const reason = resp.headers.get('X-Reason') || resp.statusText || `HTTP ${resp.status}`
          lastError = new Error(`${server}${ep.path}: ${reason}`)
          continue
        }

        const data = (await resp.json()) as {
          url?: string
          sha256?: string
          size?: number
          type?: string
        }
        const safeUrl = sanitizeHttpUrl(data.url)
        if (!safeUrl) {
          lastError = new Error(`${server} returned an unsafe or missing URL`)
          continue
        }

        // For raw /upload (untransformed), enforce SHA-256 descriptor match (fail-closed).
        // For /media (server-side EXIF stripping / transcoding), the returned hash may differ.
        const returnedHash = (data.sha256 || '').toLowerCase()
        if (ep.path === '/upload' && returnedHash && returnedHash !== hash) {
          lastError = new Error(`${server} returned mismatched SHA-256 descriptor`)
          continue
        }

        return {
          url: safeUrl,
          sha256: returnedHash || hash,
          size: typeof data.size === 'number' ? data.size : file.size,
          type: data.type || uploadMimeType || 'application/octet-stream',
          server,
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
      }
    }
  }

  throw lastError
}

/**
 * Builds a NIP-92 `imeta` tag carrying URL, MIME type, SHA-256 hash, size, and optional alt text.
 */
export function buildImetaTag(upload: BlossomUploadResult, altText?: string): string[] {
  const tag = [
    'imeta',
    `url ${upload.url}`,
    `m ${upload.type}`,
    `x ${upload.sha256}`,
    `size ${upload.size}`,
  ]
  const cleanAlt = altText?.trim()
  if (cleanAlt) {
    tag.push(`alt ${cleanAlt}`)
  }
  return tag
}
