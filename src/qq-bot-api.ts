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
const PANEL_API_BASE = 'https://api.bot.qq.com/v2'
const MAX_GROUP_IMAGE_BYTES = 5 * 1024 * 1024
const IMAGE_FETCH_TIMEOUT_MS = 15_000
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
  method: 'GET' | 'POST' | 'PUT',
  body?: unknown,
  retry = true,
) {
  const token = await accessToken(config, !retry)
  const base = path.startsWith('/panels')
    ? PANEL_API_BASE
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

function detectImageFileName(bytes: Uint8Array): string | null {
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
    return 'poster.png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'poster.jpg'
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'poster.gif'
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
    return 'poster.webp'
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

async function downloadQqImage(
  imageUrl: string,
): Promise<{ bytes: Uint8Array; fileName: string }> {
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
  const bytes = await readBoundedBytes(response, MAX_GROUP_IMAGE_BYTES)
  if (!bytes.byteLength) throw new Error('Image response was empty')
  const fileName = detectImageFileName(bytes)
  if (!fileName) throw new Error('Image URL did not return a supported image')
  return { bytes, fileName }
}

export async function sendQqGroupImageWithReceipt(
  config: QqBotApiConfig,
  groupOpenId: string,
  imageUrl: string,
): Promise<QqGroupMessageReceipt> {
  // Fetch on Cloudflare Workers and upload via base64 file_data so overseas CDNs (e.g. YouTube)
  // unreachable from QQ's mainland China servers still work reliably.
  const { bytes, fileName } = await downloadQqImage(imageUrl)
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
