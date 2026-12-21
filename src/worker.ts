import { WorkerEntrypoint } from 'cloudflare:workers'
import { KOOK_VOICE_BATCH_SIZE, readKookRosters, type KookVoiceBatchBinding } from './kook-voice.ts'
import { qqBotConfig } from './qq-bot.ts'
import { sendQqGroupMessageWithReceipt, type QqGroupMessageReceipt } from './qq-bot-api.ts'
import { syncChangedQqGroupCommandPanel } from './qq-command-panel.ts'
import { qqWebhook, type BotEnvironment } from './webhook.ts'

const worker = {
  async scheduled(_controller: ScheduledController, env: BotEnvironment) {
    const config = qqBotConfig(env)
    if (!config?.allowedGroupOpenId) throw new Error('QQ bot or allowed group is not configured')
    console.info(
      '[qq-bot] command panel',
      await syncChangedQqGroupCommandPanel(config, env.BOT_STATE),
    )
  },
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
}

export class KookVoiceBatch extends WorkerEntrypoint<BotEnvironment> {
  async rosters(ids: string[]) {
    const token = this.env.KOOK_BOT_TOKEN?.trim()
    if (!token || ids.length > KOOK_VOICE_BATCH_SIZE) throw new Error('Invalid KOOK voice batch')
    return readKookRosters(token, ids)
  }
}
