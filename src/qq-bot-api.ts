import { createHash } from 'node:crypto'

export interface QqBotApiConfig {
  appId: string
  appSecret: string
}

export interface QqGroupMessageReceipt {
  messageId: string | null
  timestamp: string | null
}

interface QqAccessToken {
  value: string
  expiresAt: number
}

const TOKEN_ENDPOINT = 'https://bots.qq.com/app/getAppAccessToken'
const API_ORIGIN = 'https://api.sgroup.qq.com'
const BOT_API_V2_BASE = 'https://api.bot.qq.com/v2'
const MAX_GROUP_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_MATERIAL_IMAGE_BYTES = 10 * 1024 * 1024
const DEFAULT_POSTER_WIDTH = 1280
const DEFAULT_POSTER_HEIGHT = 720
const IMAGE_FETCH_TIMEOUT_MS = 15_000
const MEDIA_QUOTA_EXCEEDED_CODE = 40035007
const MAX_MEDIA_LIST_PAGES = 20
let cachedAccessToken: QqAccessToken | null = null

export class QqBotApiError extends Error {
  readonly status: number
  readonly code: number | null

  constructor(status: number, code: number | null, detail?: string | null) {
    const suffix = detail ? `: ${detail}` : ''
    super(`QQ bot API request failed with ${status}${code === null ? '' : ` (${code})`}${suffix}`)
    this.status = status
    this.code = code
  }
}

function qqApiCode(value: unknown) {
  if (!value || typeof value !== 'object') return null
  const { err_code, code: responseCode } = value as { err_code?: unknown; code?: unknown }
  const code = err_code ?? responseCode
  return typeof code === 'number' && Number.isSafeInteger(code) ? code : null
}

function qqApiDetail(value: unknown) {
  if (!value || typeof value !== 'object') return null
  const { message } = value as { message?: unknown }
  if (typeof message !== 'string') return null
  const trimmed = message.trim()
  return trimmed ? trimmed.slice(0, 160) : null
}

async function accessToken(config: QqBotApiConfig, forceRefresh = false) {
  const now = Date.now()
  if (!forceRefresh && cachedAccessToken && cachedAccessToken.expiresAt > now + 60_000) {
    return cachedAccessToken.value
  }
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      appId: config.appId,
      clientSecret: config.appSecret,
    }),
  })
  const payload = (await response.json().catch(() => null)) as {
    access_token?: unknown
    expires_in?: unknown
    err_code?: unknown
    code?: unknown
  } | null
  if (!response.ok || !payload || typeof payload.access_token !== 'string') {
    throw new QqBotApiError(response.status, qqApiCode(payload), qqApiDetail(payload))
  }
  const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : 300
  cachedAccessToken = {
    value: payload.access_token,
    expiresAt: now + Math.max(60, expiresIn) * 1000,
  }
  return cachedAccessToken.value
}

export async function qqBotApiRequest(
  config: QqBotApiConfig,
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body?: unknown,
  retry = true,
) {
  const token = await accessToken(config, !retry)
  const base =
    path.startsWith('/panels') || path.startsWith('/media-images')
      ? BOT_API_V2_BASE
      : path.startsWith('/interactions/')
        ? API_ORIGIN
        : `${API_ORIGIN}/v2`
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `QQBot ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (response.status === 401 && retry) return qqBotApiRequest(config, path, method, body, false)
  if (!response.ok) {
    const errorPayload = await response.json().catch(() => null)
    throw new QqBotApiError(response.status, qqApiCode(errorPayload), qqApiDetail(errorPayload))
  }
  return response
}

export async function readQqMessageReceipt(response: Response): Promise<QqGroupMessageReceipt> {
  const payload = (await response.json().catch(() => null)) as {
    id?: unknown
    timestamp?: unknown
  } | null
  const messageId =
    typeof payload?.id === 'string' && payload.id.trim() ? payload.id.trim() : null
  const timestamp =
    typeof payload?.timestamp === 'string' && payload.timestamp.trim()
      ? payload.timestamp.trim()
      : typeof payload?.timestamp === 'number' && Number.isFinite(payload.timestamp)
        ? String(payload.timestamp)
        : null
  return { messageId, timestamp }
}

export function sendQqGroupMessage(
  config: QqBotApiConfig,
  groupOpenId: string,
  content: string,
  eventId?: string,
) {
  return qqBotApiRequest(config, `/groups/${encodeURIComponent(groupOpenId)}/messages`, 'POST', {
    content,
    msg_type: 0,
    ...(eventId ? { event_id: eventId } : {}),
  })
}

export async function sendQqGroupMessageWithReceipt(
  config: QqBotApiConfig,
  groupOpenId: string,
  content: string,
  eventId?: string,
): Promise<QqGroupMessageReceipt> {
  return readQqMessageReceipt(await sendQqGroupMessage(config, groupOpenId, content, eventId))
}

interface DownloadedImage {
  bytes: Uint8Array
  fileName: string
  contentType: string
  width: number
  height: number
}

function uint16BE(bytes: Uint8Array, offset: number) {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
}

function uint16LE(bytes: Uint8Array, offset: number) {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

function uint32BE(bytes: Uint8Array, offset: number) {
  return (
    (((bytes[offset] ?? 0) << 24) >>> 0) +
    ((bytes[offset + 1] ?? 0) << 16) +
    ((bytes[offset + 2] ?? 0) << 8) +
    (bytes[offset + 3] ?? 0)
  )
}

function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
    if (offset >= bytes.length) return null
    const marker = bytes[offset] ?? 0
    offset += 1
    if (marker === 0xd9 || marker === 0xda) return null
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.length) return null
    const length = uint16BE(bytes, offset)
    if (length < 2 || offset + length > bytes.length) return null
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof && length >= 7) {
      const height = uint16BE(bytes, offset + 3)
      const width = uint16BE(bytes, offset + 5)
      if (width > 0 && height > 0) return { width, height }
    }
    offset += length
  }
  return null
}

function webpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 30) return null
  const chunk = String.fromCharCode(
    bytes[12] ?? 0,
    bytes[13] ?? 0,
    bytes[14] ?? 0,
    bytes[15] ?? 0,
  )
  if (chunk === 'VP8 ' && bytes.length >= 30) {
    const width = uint16LE(bytes, 26) & 0x3fff
    const height = uint16LE(bytes, 28) & 0x3fff
    if (width > 0 && height > 0) return { width, height }
  }
  if (chunk === 'VP8L' && bytes.length >= 25) {
    const b0 = bytes[21] ?? 0
    const b1 = bytes[22] ?? 0
    const b2 = bytes[23] ?? 0
    const b3 = bytes[24] ?? 0
    const width = 1 + (b0 | ((b1 & 0x3f) << 8))
    const height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10))
    if (width > 0 && height > 0) return { width, height }
  }
  if (chunk === 'VP8X' && bytes.length >= 30) {
    const width = 1 + ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16))
    const height = 1 + ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16))
    if (width > 0 && height > 0) return { width, height }
  }
  return null
}

function detectImageMetadata(
  bytes: Uint8Array,
): { fileName: string; contentType: string; width: number; height: number } | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    const width = bytes.length >= 24 ? uint32BE(bytes, 16) : 0
    const height = bytes.length >= 24 ? uint32BE(bytes, 20) : 0
    return {
      fileName: 'poster.png',
      contentType: 'image/png',
      width: width > 0 ? width : DEFAULT_POSTER_WIDTH,
      height: height > 0 ? height : DEFAULT_POSTER_HEIGHT,
    }
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const dims = jpegDimensions(bytes)
    return {
      fileName: 'poster.jpg',
      contentType: 'image/jpeg',
      width: dims?.width ?? DEFAULT_POSTER_WIDTH,
      height: dims?.height ?? DEFAULT_POSTER_HEIGHT,
    }
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    const width = bytes.length >= 10 ? uint16LE(bytes, 6) : 0
    const height = bytes.length >= 10 ? uint16LE(bytes, 8) : 0
    return {
      fileName: 'poster.gif',
      contentType: 'image/gif',
      width: width > 0 ? width : DEFAULT_POSTER_WIDTH,
      height: height > 0 ? height : DEFAULT_POSTER_HEIGHT,
    }
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const dims = webpDimensions(bytes)
    return {
      fileName: 'poster.webp',
      contentType: 'image/webp',
      width: dims?.width ?? DEFAULT_POSTER_WIDTH,
      height: dims?.height ?? DEFAULT_POSTER_HEIGHT,
    }
  }
  return null
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader !== null && /^\d+$/.test(lengthHeader) && Number(lengthHeader) > maxBytes) {
    throw new Error(`Image exceeds ${maxBytes} byte limit`)
  }
  const reader = response.body?.getReader()
  if (!reader) {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) throw new Error(`Image exceeds ${maxBytes} byte limit`)
    return buffer
  }
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error(`Image exceeds ${maxBytes} byte limit`)
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

export function inspectQqImageBytes(
  bytes: Uint8Array,
  maxBytes = MAX_MATERIAL_IMAGE_BYTES,
): DownloadedImage {
  if (!bytes.byteLength) throw new Error('Image response was empty')
  if (bytes.byteLength > maxBytes) throw new Error(`Image exceeds ${maxBytes} byte limit`)
  const metadata = detectImageMetadata(bytes)
  if (!metadata) throw new Error('Image URL did not return a supported image')
  return { bytes, ...metadata }
}

async function downloadQqImage(
  imageUrl: string,
  maxBytes = MAX_GROUP_IMAGE_BYTES,
): Promise<DownloadedImage> {
  let parsed: URL
  try {
    parsed = new URL(imageUrl)
  } catch {
    throw new Error('Invalid image URL')
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new Error('Invalid image URL')
  }
  const response = await fetch(imageUrl, {
    redirect: 'follow',
    headers: { accept: 'image/*,*/*;q=0.8' },
    signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
  })
  if (response.url) {
    const finalUrl = new URL(response.url)
    if (finalUrl.protocol !== 'https:') throw new Error('Image redirect used non-HTTPS URL')
  }
  if (!response.ok) {
    throw new Error(`Image fetch failed with ${response.status}`)
  }
  const bytes = await readBoundedBytes(response, maxBytes)
  return inspectQqImageBytes(bytes, maxBytes)
}

function escapeMarkdownSegment(text: string) {
  return text.replace(/[\\*_~`[\]()<>#!|]/g, '\\$&')
}

function escapeMarkdownLine(line: string) {
  const urlPattern = /https?:\/\/[^\s<>()[\]"'，。！？；：、）】》]+/g
  let out = ''
  let lastIndex = 0
  for (const match of line.matchAll(urlPattern)) {
    const start = match.index ?? 0
    if (start > lastIndex) out += escapeMarkdownSegment(line.slice(lastIndex, start))
    let candidate = match[0]
    let trailing = ''
    while (candidate.length > 0 && /[.,!?;:]$/.test(candidate)) {
      trailing = candidate.slice(-1) + trailing
      candidate = candidate.slice(0, -1)
    }
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        out += `<${candidate}>${escapeMarkdownSegment(trailing)}`
      } else {
        out += escapeMarkdownSegment(match[0])
      }
    } catch {
      out += escapeMarkdownSegment(match[0])
    }
    lastIndex = start + match[0].length
  }
  if (lastIndex < line.length) out += escapeMarkdownSegment(line.slice(lastIndex))
  return out
    .replace(/^(\s*)([-+])(\s+)/, '$1\\$2$3')
    .replace(/^(\s*\d+)\.(\s+)/, '$1\\.$2')
}

export function formatMarkdownPlainText(content: string) {
  return content
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(escapeMarkdownLine)
    .join('\n')
}

async function deleteQqMediaImage(config: QqBotApiConfig, imageId: string) {
  await qqBotApiRequest(config, `/media-images/${encodeURIComponent(imageId)}/delete`, 'DELETE')
}

async function evictOldestQqMediaImage(config: QqBotApiConfig): Promise<boolean> {
  let cursor = ''
  let oldest: { imageId: string; createdAt: number } | null = null
  for (let page = 0; page < MAX_MEDIA_LIST_PAGES; page += 1) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
    const response = await qqBotApiRequest(config, `/media-images${query}`, 'GET')
    const payload = (await response.json().catch(() => null)) as {
      images?: Array<{ image_id?: unknown; created_at?: unknown }>
      next_cursor?: unknown
    } | null
    const images = Array.isArray(payload?.images) ? payload.images : []
    for (const item of images) {
      if (typeof item?.image_id !== 'string' || !item.image_id.trim()) continue
      const createdAt = typeof item.created_at === 'number' ? item.created_at : Number.MAX_SAFE_INTEGER
      if (!oldest || createdAt <= oldest.createdAt) {
        oldest = { imageId: item.image_id.trim(), createdAt }
      }
    }
    const nextCursor = typeof payload?.next_cursor === 'string' ? payload.next_cursor.trim() : ''
    if (!nextCursor || nextCursor === cursor) break
    cursor = nextCursor
  }
  if (!oldest) return false
  await deleteQqMediaImage(config, oldest.imageId)
  return true
}

function isMediaQuotaExceeded(error: unknown) {
  return error instanceof QqBotApiError && error.code === MEDIA_QUOTA_EXCEEDED_CODE
}

async function prepareQqMediaUpload(
  config: QqBotApiConfig,
  body: {
    file_name: string
    file_size: number
    content_type: string
    md5: string
    sha1: string
  },
) {
  try {
    return await qqBotApiRequest(config, '/media-images/prepare', 'POST', body)
  } catch (error) {
    if (!isMediaQuotaExceeded(error) || !(await evictOldestQqMediaImage(config))) throw error
    return qqBotApiRequest(config, '/media-images/prepare', 'POST', body)
  }
}

async function completeQqMediaUpload(config: QqBotApiConfig, uploadId: string, md5: string) {
  try {
    return await qqBotApiRequest(config, '/media-images/complete', 'POST', {
      upload_id: uploadId,
      md5,
    })
  } catch (error) {
    if (!isMediaQuotaExceeded(error) || !(await evictOldestQqMediaImage(config))) throw error
    return qqBotApiRequest(config, '/media-images/complete', 'POST', {
      upload_id: uploadId,
      md5,
    })
  }
}

async function uploadQqMediaImage(
  config: QqBotApiConfig,
  image: DownloadedImage,
): Promise<{ imageId: string; url: string }> {
  const md5 = createHash('md5').update(image.bytes).digest('hex')
  const sha1 = createHash('sha1').update(image.bytes).digest('hex')
  const prepared = await prepareQqMediaUpload(config, {
    file_name: image.fileName,
    file_size: image.bytes.byteLength,
    content_type: image.contentType,
    md5,
    sha1,
  })
  const preparePayload = (await prepared.json().catch(() => null)) as {
    upload_id?: unknown
    presigned_url?: unknown
  } | null
  const uploadId =
    typeof preparePayload?.upload_id === 'string' && preparePayload.upload_id.trim()
      ? preparePayload.upload_id.trim()
      : null
  const presignedUrl =
    typeof preparePayload?.presigned_url === 'string' && preparePayload.presigned_url.trim()
      ? preparePayload.presigned_url.trim()
      : null
  if (!uploadId || !presignedUrl) {
    throw new Error('QQ media prepare did not return upload_id and presigned_url')
  }
  const putResponse = await fetch(presignedUrl, {
    method: 'PUT',
    headers: { 'content-type': image.contentType },
    body: image.bytes,
    signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
  })
  if (!putResponse.ok) {
    throw new Error(`QQ media upload PUT failed with ${putResponse.status}`)
  }
  const etag = putResponse.headers
    .get('etag')
    ?.replace(/^W\//i, '')
    .replace(/^"|"$/g, '')
    .trim()
  const completed = await completeQqMediaUpload(config, uploadId, etag || md5)
  const completePayload = (await completed.json().catch(() => null)) as {
    image_id?: unknown
    url?: unknown
  } | null
  const imageId =
    typeof completePayload?.image_id === 'string' && completePayload.image_id.trim()
      ? completePayload.image_id.trim()
      : null
  const mediaUrl =
    typeof completePayload?.url === 'string' && completePayload.url.startsWith('qqbot-media://')
      ? completePayload.url.trim()
      : null
  if (!imageId || !mediaUrl) {
    throw new Error('QQ media complete did not return image_id and qqbot-media url')
  }
  return { imageId, url: mediaUrl }
}

async function sendQqGroupMarkdownWithDownloadedImage(
  config: QqBotApiConfig,
  groupOpenId: string,
  content: string,
  image: DownloadedImage,
): Promise<QqGroupMessageReceipt> {
  const uploaded = await uploadQqMediaImage(config, image)
  try {
    const markdown = `${formatMarkdownPlainText(content)}\n\n![海报 #${image.width}px #${image.height}px](${uploaded.url})`
    const response = await sendQqGroupMarkdown(config, groupOpenId, markdown)
    return await readQqMessageReceipt(response)
  } finally {
    // QQ copies the image into the sent message; deleting the material frees the 100-image quota.
    await deleteQqMediaImage(config, uploaded.imageId).catch(error => {
      console.warn('[qq-bot] media image cleanup failed', {
        imageId: uploaded.imageId,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }
}

export async function sendQqGroupMarkdownWithImageReceipt(
  config: QqBotApiConfig,
  groupOpenId: string,
  content: string,
  imageUrl: string,
): Promise<QqGroupMessageReceipt> {
  const image = await downloadQqImage(imageUrl, MAX_MATERIAL_IMAGE_BYTES)
  return sendQqGroupMarkdownWithDownloadedImage(config, groupOpenId, content, image)
}

export async function sendQqGroupMarkdownWithImageBytesReceipt(
  config: QqBotApiConfig,
  groupOpenId: string,
  content: string,
  imageBytes: ArrayBuffer | Uint8Array,
): Promise<QqGroupMessageReceipt> {
  const bytes = imageBytes instanceof Uint8Array ? imageBytes : new Uint8Array(imageBytes)
  const image = inspectQqImageBytes(bytes, MAX_MATERIAL_IMAGE_BYTES)
  return sendQqGroupMarkdownWithDownloadedImage(config, groupOpenId, content, image)
}

export async function sendQqGroupImageWithReceipt(
  config: QqBotApiConfig,
  groupOpenId: string,
  imageUrl: string,
): Promise<QqGroupMessageReceipt> {
  // Fetch on Cloudflare Workers and upload via base64 file_data so overseas CDNs (e.g. YouTube)
  // unreachable from QQ's mainland China servers still work reliably.
  const { bytes, fileName } = await downloadQqImage(imageUrl, MAX_GROUP_IMAGE_BYTES)
  const group = `/groups/${encodeURIComponent(groupOpenId)}`
  const upload = await qqBotApiRequest(config, `${group}/files`, 'POST', {
    file_type: 1,
    file_name: fileName,
    file_data: Buffer.from(bytes).toString('base64'),
    srv_send_msg: false,
  })
  const payload = (await upload.json().catch(() => null)) as { file_info?: unknown } | null
  if (typeof payload?.file_info !== 'string' || !payload.file_info.trim()) {
    throw new Error('QQ media upload did not return file_info')
  }
  const response = await qqBotApiRequest(config, `${group}/messages`, 'POST', {
    msg_type: 7,
    media: { file_info: payload.file_info },
  })
  return readQqMessageReceipt(response)
}

function directSendDenied(error: unknown): error is QqBotApiError {
  return error instanceof QqBotApiError && (error.code === 40034105 || error.code === 40034100)
}

export async function sendQqGroupPng(
  config: QqBotApiConfig,
  message: { groupOpenId: string; messageId: string },
  image: ArrayBuffer,
  fileName = 'cs2-today.png',
) {
  const group = `/groups/${encodeURIComponent(message.groupOpenId)}`
  const body = {
    file_type: 1,
    file_name: fileName,
    file_data: Buffer.from(image).toString('base64'),
  }
  try {
    await qqBotApiRequest(config, `${group}/files`, 'POST', {
      ...body,
      srv_send_msg: true,
    })
    return
  } catch (error) {
    if (!directSendDenied(error)) throw error
    console.info('[qq-bot] direct group image denied; replying to command', {
      code: error.code,
    })
  }

  const upload = await qqBotApiRequest(config, `${group}/files`, 'POST', {
    ...body,
    srv_send_msg: false,
  })
  const { file_info } = (await upload.json()) as { file_info?: string }
  if (!file_info) throw new Error('QQ media upload did not return file_info')
  await qqBotApiRequest(config, `${group}/messages`, 'POST', {
    msg_type: 7,
    media: { file_info },
    msg_id: message.messageId,
    msg_seq: 1,
  })
}

export async function sendQqGroupQuery(
  config: QqBotApiConfig,
  message: { groupOpenId: string; messageId: string },
  content: string,
) {
  const path = `/groups/${encodeURIComponent(message.groupOpenId)}/messages`
  const body = { msg_type: 0, content }
  try {
    await qqBotApiRequest(config, path, 'POST', body)
  } catch (error) {
    if (!directSendDenied(error)) throw error
    console.info('[qq-bot] direct group query denied; replying to command', {
      code: error.code,
    })
    await qqBotApiRequest(config, path, 'POST', {
      ...body,
      msg_id: message.messageId,
      msg_seq: 1,
    })
  }
}

export function sendQqGroupMarkdown(
  config: QqBotApiConfig,
  groupOpenId: string,
  content: string,
  eventId?: string,
) {
  return qqBotApiRequest(config, `/groups/${encodeURIComponent(groupOpenId)}/messages`, 'POST', {
    msg_type: 2,
    markdown: { content },
    ...(eventId ? { event_id: eventId } : {}),
  })
}
