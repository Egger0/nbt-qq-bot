import { chatActivityHash } from './chat-activity.ts'
import { clubRequest, type ClubService } from './club.ts'
import { sendKookVoice, type KookVoiceBatchBinding } from './kook-voice.ts'
import {
  deferQqWebhookEvent,
  qqBotConfig,
  qqGroupButton,
  qqGroupMemberAdd,
  qqGroupMessage,
  qqWebhookVerification,
  replyToQqGroup,
  verifyQqWebhookSignature,
  type QqBotConfig,
  type QqCommand,
  type QqGroupMemberAdd,
  type QqGroupMessage,
  type QqWebhookExecutionContext,
} from './qq-bot.ts'
import {
  QqBotApiError,
  qqBotApiRequest,
  sendQqGroupMarkdown,
  sendQqGroupMessage,
  sendQqGroupPng,
  sendQqGroupQuery,
} from './qq-bot-api.ts'
import { qqHelpPage, sendQqHelpMenu } from './qq-help-menu.ts'
import { syncQqGroupCommandPanelOnce, type CommandPanelStore } from './qq-command-panel.ts'
import type { ProMatchScreenshotBrowser } from './screenshot-browser.ts'

export interface BotEnvironment {
  QQ_BOT_APP_ID?: string
  QQ_BOT_APP_SECRET?: string
  QQ_BOT_ALLOWED_GROUP_OPEN_ID?: string
  KOOK_BOT_TOKEN?: string
  BROWSER?: ProMatchScreenshotBrowser
  CLUB: ClubService
  BOT_STATE: CommandPanelStore
}

type BotContext = QqWebhookExecutionContext & {
  exports?: { KookVoiceBatch?: KookVoiceBatchBinding }
}

const PUBLIC_QUERIES = new Set<QqCommand['kind']>([
  'leaderboard',
  'current_tournament',
  'loadouts',
  'pro_stardust_list',
  'pro_stardust_accuracy',
  'pro_stardust_help',
])

async function welcome(config: QqBotConfig, env: BotEnvironment, event: QqGroupMemberAdd) {
  const { groupOpenId, eventId, memberOpenId } = event
  if (!/^[a-zA-Z0-9_-]+$/.test(memberOpenId)) return
  const reservation = await clubRequest(env.CLUB, groupOpenId, {
    action: 'welcome',
    id: eventId,
    member: memberOpenId,
  })
  if (!reservation.ok) return
  await reservation.body?.cancel()
  try {
    await sendQqGroupMarkdown(
      config,
      groupOpenId,
      `<qqbot-at-user id="${memberOpenId}" /> 欢迎加入宁理电竞社！请前往群公告或机器人菜单打开官网注册成员。`,
      eventId,
    )
  } catch (error) {
    await clubRequest(env.CLUB, groupOpenId, {
      action: 'release-welcome',
      id: eventId,
    })
    throw error
  }
}

async function groupCommand(
  config: QqBotConfig,
  env: BotEnvironment,
  context: BotContext,
  message: QqGroupMessage,
  command: QqCommand,
) {
  if (!config.allowedGroupOpenId) {
    if (command.kind === 'check_in') {
      await replyToQqGroup(
        config,
        message,
        `机器人正在完成官方群绑定。请将这串群标识发给平台负责人：${message.groupOpenId}`,
      )
    }
    return
  }

  const { groupOpenId, messageId, memberOpenId } = message
  if (groupOpenId !== config.allowedGroupOpenId) return
  const claim = await clubRequest(env.CLUB, groupOpenId, {
    action: 'claim',
    id: messageId,
  })
  if (!claim.ok) return
  if (command.kind === 'help') {
    await sendQqHelpMenu(config, groupOpenId, 'main', {
      msg_id: messageId,
      msg_seq: 1,
    })
    return
  }
  if (command.kind === 'kook_voice') {
    await sendKookVoice(
      config,
      message,
      env.KOOK_BOT_TOKEN,
      env.BROWSER,
      Date.now(),
      context.exports?.KookVoiceBatch,
    )
    return
  }
  if (command.kind === 'today_pro_matches') {
    const card = await clubRequest(env.CLUB, groupOpenId, { action: 'today' })
    if (card.headers.get('content-type')?.startsWith('image/png')) {
      await sendQqGroupPng(config, message, await card.arrayBuffer())
    } else {
      await sendQqGroupQuery(config, message, await card.text())
    }
    return
  }
  const cardName =
    command.kind === 'pro_stardust_accuracy'
      ? 'cs2-stardust-accuracy.png'
      : command.kind === 'pro_stardust_list'
        ? 'cs2-stardust-picks.png'
        : null
  const response = await clubRequest(
    env.CLUB,
    groupOpenId,
    { action: 'command', member: memberOpenId, command, avatar: message.avatar },
    cardName ? 'image/png' : undefined,
  )
  if (!response.ok) return
  if (cardName && response.headers.get('content-type')?.startsWith('image/png')) {
    await sendQqGroupPng(config, message, await response.arrayBuffer(), cardName)
    return
  }
  const reply = await response.text()
  if (PUBLIC_QUERIES.has(command.kind)) {
    await sendQqGroupQuery(config, message, reply)
    return
  }
  try {
    await replyToQqGroup(config, message, reply)
  } catch (error) {
    if (
      command.kind !== 'pro_stardust_pick' ||
      !(error instanceof QqBotApiError) ||
      ![40034005, 40034024, 40034128].includes(error.code ?? 0)
    )
      throw error
    console.info('[qq-bot] prediction reply rejected; using a group message', { code: error.code })
    const sent = await sendQqGroupMessage(config, groupOpenId, reply)
    await sent.body?.cancel()
  }
}

export async function qqWebhook(request: Request, env: BotEnvironment, context: BotContext) {
  const config = qqBotConfig(env)
  if (!config) return new Response('QQ bot is not configured', { status: 503 })
  const body = await request.text()
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch {
    return new Response('Invalid JSON', { status: 400 })
  }
  const verification = qqWebhookVerification(payload, config.appSecret)
  if (verification) return Response.json(verification)
  if (
    request.headers.get('x-bot-appid') !== config.appId ||
    !verifyQqWebhookSignature(request.headers, body, config.appSecret)
  ) {
    return new Response('Forbidden', { status: 403 })
  }
  const button = qqGroupButton(payload)
  if (button) {
    const page = qqHelpPage(button.buttonData)
    if (page && button.groupOpenId === config.allowedGroupOpenId) {
      deferQqWebhookEvent(
        context,
        (async () => {
          const claim = await clubRequest(env.CLUB, button.groupOpenId, {
            action: 'claim',
            id: `interaction:${button.interactionId}`,
          })
          if (!claim.ok) return
          await qqBotApiRequest(
            config,
            `/interactions/${encodeURIComponent(button.interactionId)}`,
            'PUT',
            { code: 0 },
          )
          await sendQqHelpMenu(config, button.groupOpenId, page, {
            event_id: button.eventId,
          })
        })(),
      )
    }
  } else {
    const member = qqGroupMemberAdd(payload)
    if (member) {
      if (member.groupOpenId === config.allowedGroupOpenId)
        deferQqWebhookEvent(context, welcome(config, env, member))
    } else {
      const message = qqGroupMessage(payload)
      const panelCheck =
        message?.groupOpenId === config.allowedGroupOpenId &&
        syncQqGroupCommandPanelOnce(config, env.BOT_STATE)
      if (panelCheck) deferQqWebhookEvent(context, panelCheck)
      if (message?.command)
        deferQqWebhookEvent(context, groupCommand(config, env, context, message, message.command))
      else if (message && message.groupOpenId === config.allowedGroupOpenId) {
        const { content, groupOpenId, messageId, memberOpenId: member, avatar, sentAt } = message
        const contentHash = chatActivityHash(content, config.appSecret)
        if (contentHash)
          deferQqWebhookEvent(
            context,
            clubRequest(env.CLUB, groupOpenId, {
              action: 'chat-reward',
              id: messageId,
              member,
              contentHash,
              sentAt,
              avatar,
            }),
          )
        else if (avatar)
          deferQqWebhookEvent(
            context,
            clubRequest(env.CLUB, groupOpenId, {
              action: 'fill-avatar',
              member,
              avatar,
            }),
          )
      }
    }
  }
  return new Response(null, { status: 204 })
}
