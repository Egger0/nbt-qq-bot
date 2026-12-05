import { WorkerEntrypoint } from 'cloudflare:workers'
import { KOOK_VOICE_BATCH_SIZE, readKookRosters, type KookVoiceBatchBinding } from './kook-voice.ts'
import { qqBotConfig } from './qq-bot.ts'
import {
  QqBotApiError,
  sendQqGroupMessageWithReceipt,
  type QqGroupMessageReceipt,
} from './qq-bot-api.ts'
import { syncQqGroupCommandPanel } from './qq-command-panel.ts'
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

export class QqDelivery extends WorkerEntrypoint<BotEnvironment> {
  fetch(request: Request) {
    return worker.fetch(request, this.env, this.ctx)
  }

  async sendGroupMessage(group: string, content: string): Promise<QqGroupMessageReceipt> {
    const config = qqBotConfig(this.env)
    if (!config || group !== config.allowedGroupOpenId)
      throw new Error('QQ delivery group not configured')
    const receipt = await sendQqGroupMessageWithReceipt(config, group, content)
    console.info('[qq-bot] group message api accepted', {
      group,
      messageId: receipt.messageId,
      timestamp: receipt.timestamp,
    })
    return receipt
  }

  async syncCommandPanel() {
    const config = qqBotConfig(this.env)
    if (!config?.allowedGroupOpenId)
      return { ok: false, error: 'QQ 机器人或目标群尚未配置。' } as const
    try {
      await syncQqGroupCommandPanel(config)
      return { ok: true } as const
    } catch (error) {
      console.error('[qq-bot] command panel sync failed', error)
      const detail =
        error instanceof QqBotApiError
          ? `（HTTP ${error.status}${error.code === null ? '' : `，QQ 错误码 ${error.code}`}）`
          : ''
      return { ok: false, error: `QQ 指令面板同步失败${detail}。` } as const
    }
  }
}

export class KookVoiceBatch extends WorkerEntrypoint<BotEnvironment> {
  async rosters(ids: string[]) {
    const token = this.env.KOOK_BOT_TOKEN?.trim()
    if (!token || ids.length > KOOK_VOICE_BATCH_SIZE) throw new Error('Invalid KOOK voice batch')
    return readKookRosters(token, ids)
  }
}
