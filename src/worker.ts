import { WorkerEntrypoint } from 'cloudflare:workers'
import { KOOK_VOICE_BATCH_SIZE, readKookRosters, type KookVoiceBatchBinding } from './kook-voice.ts'
import { qqBotConfig } from './qq-bot.ts'
import {
  sendQqGroupImageWithReceipt,
  sendQqGroupMarkdownWithImageBytesReceipt,
  sendQqGroupMarkdownWithImageReceipt,
  sendQqGroupMessageWithReceipt,
  type QqGroupMessageReceipt,
} from './qq-bot-api.ts'
import { qqWebhook, type BotEnvironment } from './webhook.ts'

const worker = {
  fetch(request: Request, env: BotEnvironment, ctx: ExecutionContext) {
    if (new URL(request.url).pathname !== '/api/qq/webhook')
      return new Response(null, { status: 404 })
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { Allow: 'POST' } })
    return qqWebhook(
      request,
      env,
      ctx as ExecutionContext & {
        exports?: { KookVoiceBatch?: KookVoiceBatchBinding }
      },
    )
  },
}

export default worker

function deliveryConfig(env: BotEnvironment, group: string) {
  const config = qqBotConfig(env)
  if (!config || group !== config.allowedGroupOpenId)
    throw new Error('QQ delivery group not configured')
  return config
}

export class QqDelivery extends WorkerEntrypoint<BotEnvironment> {
  fetch(request: Request) {
    return worker.fetch(request, this.env, this.ctx)
  }

  async sendGroupMessage(group: string, content: string): Promise<QqGroupMessageReceipt> {
    const config = deliveryConfig(this.env, group)
    const receipt = await sendQqGroupMessageWithReceipt(config, group, content)
    console.info('[qq-bot] group message api accepted', {
      group,
      messageId: receipt.messageId,
      timestamp: receipt.timestamp,
    })
    return receipt
  }

  async sendGroupImage(group: string, imageUrl: string): Promise<QqGroupMessageReceipt> {
    const config = deliveryConfig(this.env, group)
    const receipt = await sendQqGroupImageWithReceipt(config, group, imageUrl)
    console.info('[qq-bot] group image api accepted', {
      group,
      messageId: receipt.messageId,
      timestamp: receipt.timestamp,
    })
    return receipt
  }

  async sendGroupMessageWithImage(
    group: string,
    content: string,
    imageUrl: string,
  ): Promise<QqGroupMessageReceipt> {
    const config = deliveryConfig(this.env, group)
    const receipt = await sendQqGroupMarkdownWithImageReceipt(config, group, content, imageUrl)
    console.info('[qq-bot] group markdown image api accepted', {
      group,
      messageId: receipt.messageId,
      timestamp: receipt.timestamp,
    })
    return receipt
  }

  async sendGroupMessageWithImageBytes(
    group: string,
    content: string,
    imageBytes: ArrayBuffer | Uint8Array,
  ): Promise<QqGroupMessageReceipt> {
    const config = deliveryConfig(this.env, group)
    const receipt = await sendQqGroupMarkdownWithImageBytesReceipt(
      config,
      group,
      content,
      imageBytes,
    )
    console.info('[qq-bot] group markdown image bytes api accepted', {
      group,
      messageId: receipt.messageId,
      timestamp: receipt.timestamp,
    })
    return receipt
  }
}

export class KookVoiceBatch extends WorkerEntrypoint<BotEnvironment> {
  async rosters(ids: string[]) {
    const token = this.env.KOOK_BOT_TOKEN?.trim()
    if (!token || ids.length > KOOK_VOICE_BATCH_SIZE) throw new Error('Invalid KOOK voice batch')
    return readKookRosters(token, ids)
  }
}
