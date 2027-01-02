import assert from 'node:assert/strict'
import test from 'node:test'
import { qqCommand, qqWebhookVerification } from '../src/qq-bot.ts'
import { qqWebhook } from '../src/webhook.ts'

test('the bot handles signed QQ events using only the club service', async t => {
  const calls = []
  const replies = []
  const tasks = []
  const receipts = new Set()
  const panelChecks = []
  const panelRequests = []
  const bindingHint = '请先发送“/绑定 你的用户名”。'
  let rejectPredictionReply = false
  let stardustImage = true
  const config = {
    QQ_BOT_APP_ID: 'test-app-id',
    QQ_BOT_APP_SECRET: 'test-app-secret',
    QQ_BOT_ALLOWED_GROUP_OPEN_ID: 'club-group',
    BOT_STATE: {
      get: async key => void panelChecks.push(key) ?? null,
      put: async () => {},
    },
    CLUB: {
      async fetch(request) {
        assert.equal(new URL(request.url).pathname, '/api/qq/club-service')
        const data = await request.json()
        calls.push(data)
        assert.equal(data.group, 'club-group')
        if (data.action === 'fill-avatar' || data.action === 'chat-reward')
          return new Response(null, { status: 204 })
        if (data.action === 'claim') {
          if (receipts.has(data.id)) return new Response(null, { status: 409 })
          receipts.add(data.id)
          return new Response(null, { status: 204 })
        }
        if (data.action === 'today')
          return new Response(new Uint8Array([137, 80, 78, 71]), {
            headers: { 'content-type': 'image/png' },
          })
        if (data.action === 'welcome') return new Response(null, { status: 204 })
        assert.equal(data.action, 'command')
        assert.equal(data.content, undefined)
        if (data.command.kind === 'pro_stardust_accuracy') {
          assert.equal(request.headers.get('accept'), 'image/png')
          assert.equal(data.avatar, 'https://thirdqq.qlogo.cn/qq-avatar')
          assert.equal(data.member, 'member')
          return new Response(new Uint8Array([137, 80, 78, 71]), {
            headers: { 'content-type': 'image/png' },
          })
        }
        if (data.command.kind === 'pro_stardust_list') {
          assert.equal(request.headers.get('accept'), 'image/png')
          return stardustImage
            ? new Response(new Uint8Array([137, 80, 78, 71]), {
                headers: { 'content-type': 'image/png' },
              })
            : new Response('暂时没有开放星尘竞猜的职业赛。')
        }
        if (data.command.kind === 'pro_stardust_pick') {
          assert.deepEqual(data.command, {
            kind: 'pro_stardust_pick',
            matchId: 2400781,
            winnerSide: 'B',
            stake: 50,
          })
          return new Response(bindingHint)
        }
        assert.equal(request.headers.get('accept'), null)
        if (data.command.kind === 'stardust') return new Response('今日发言奖励：5 / 100 星尘')
        return new Response('网站返回的签到状态')
      },
    },
  }
  const context = { waitUntil: promise => tasks.push(promise) }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    if (target.hostname === 'bots.qq.com')
      return Response.json({
        access_token: 'test-access-token',
        expires_in: 60,
      })
    if (target.hostname === 'api.bot.qq.com') {
      panelRequests.push(target.pathname)
      return Response.json({ err_code: 500 }, { status: 500 })
    }
    assert.equal(target.hostname, 'api.sgroup.qq.com')
    const data = JSON.parse(init.body)
    replies.push({
      path: target.pathname,
      method: init.method,
      data,
    })
    if (rejectPredictionReply && data.msg_id && data.content === bindingHint)
      return Response.json({ err_code: 40034024 }, { status: 400 })
    return Response.json({})
  })
  const dispatch = async (event, { signed = true, app = config.QQ_BOT_APP_ID } = {}) => {
    const body = JSON.stringify(event)
    const timestamp = String(Date.now())
    const { signature } = qqWebhookVerification(
      { d: { plain_token: body, event_ts: timestamp } },
      config.QQ_BOT_APP_SECRET,
    )
    const result = await qqWebhook(
      new Request('https://bot.test/api/qq/webhook', {
        method: 'POST',
        body,
        headers: {
          'x-bot-appid': app,
          'x-signature-timestamp': timestamp,
          'x-signature-ed25519': signed ? signature : 'invalid',
        },
      }),
      config,
      context,
    )
    await Promise.all(tasks.splice(0))
    return result
  }
  const groupEvent = (content, id, group = 'club-group') => ({
    t: 'GROUP_MESSAGE_CREATE',
    d: {
      id,
      group_openid: group,
      content,
      author: { member_openid: 'member' },
    },
  })

  assert.equal((await dispatch(groupEvent('/签到', 'm1'), { signed: false })).status, 403)
  assert.equal((await dispatch(groupEvent('/签到', 'm1'), { app: 'other-app' })).status, 403)
  assert.equal((await dispatch(groupEvent('/签到', 'm1', 'other-group'))).status, 204)
  assert.equal(calls.length, 0)
  assert.equal((await dispatch(groupEvent('/签到', 'm1'))).status, 204)
  assert.equal(replies[0].data.content, '网站返回的签到状态')
  assert.equal(replies[0].data.msg_id, 'm1')
  await dispatch(groupEvent('/签到', 'm1'))
  assert.equal(replies.length, 1)

  await dispatch(groupEvent('/帮助', 'm2'))
  assert.match(replies[1].data.markdown.content, /蛋酥功能菜单/)
  assert.deepEqual(
    replies[1].data.keyboard.content.rows[2].buttons.map(button => button.action.data),
    ['https://cn.nbtesportsclub.online/register', 'https://kook.vip/aifTYw'],
  )
  await dispatch({
    id: 'INTERACTION_CREATE:ev1',
    t: 'INTERACTION_CREATE',
    d: {
      id: 'ev1',
      type: 11,
      chat_type: 1,
      group_openid: 'club-group',
      data: { resolved: { button_data: 'help:events' } },
    },
  })
  assert.equal(replies[2].path, '/interactions/ev1')
  assert.equal(replies[3].data.event_id, 'INTERACTION_CREATE:ev1')
  assert.ok(replies[3].data.markdown.content.includes(encodeURIComponent('/赛事竞猜榜')))
  await dispatch(groupEvent('/今日赛事', 'm3'))
  assert.equal(replies[4].path, '/v2/groups/club-group/files')
  assert.equal(replies[4].data.srv_send_msg, true)
  await dispatch({
    id: 'join1',
    t: 'GROUP_MEMBER_ADD',
    d: { group_openid: 'club-group', member_openid: 'member' },
  })
  assert.match(
    replies[5].data.markdown.content,
    /<qqbot-at-user id="member" \/> 欢迎加入宁理电竞社/,
  )

  await dispatch(groupEvent('/星尘竞猜', 'm4'))
  assert.equal(replies[6].path, '/v2/groups/club-group/files')
  assert.equal(replies[6].data.file_name, 'cs2-stardust-picks.png')
  assert.equal(replies[6].data.file_data, 'iVBORw==')
  stardustImage = false
  await dispatch(groupEvent('/星尘竞猜', 'm5'))
  assert.equal(replies[7].data.content, '暂时没有开放星尘竞猜的职业赛。')

  const rank = groupEvent('/赛事竞猜榜', 'm6')
  rank.d.author.avatar = 'https://thirdqq.qlogo.cn/qq-avatar'
  await dispatch(rank)
  assert.equal(replies[8].path, '/v2/groups/club-group/files')
  assert.equal(replies[8].data.file_name, 'cs2-stardust-accuracy.png')
  assert.equal(replies[8].data.srv_send_msg, true)
  rank.d.content = '/竞猜榜'
  rank.d.id = 'm7'
  await dispatch(rank)
  assert.deepEqual(replies[9], replies[8])
  assert.equal(replies.length, 10)

  const before = calls.length
  const ordinary = groupEvent('嗯', 'chat-1')
  ordinary.d.author.avatar = 'https://thirdqq.qlogo.cn/qq-avatar'
  assert.equal((await dispatch(ordinary, { signed: false })).status, 403)
  await dispatch({ ...ordinary, d: { ...ordinary.d, group_openid: 'other-group' } })
  await dispatch({ ...ordinary, d: { ...ordinary.d, author: { ...ordinary.d.author, bot: true } } })
  assert.equal(calls.length, before)
  assert.equal((await dispatch(ordinary)).status, 204)
  assert.deepEqual(calls.slice(before), [
    {
      group: 'club-group',
      action: 'fill-avatar',
      member: 'member',
      avatar: 'https://thirdqq.qlogo.cn/qq-avatar',
    },
  ])
  await dispatch(groupEvent('嗯！', 'chat-2'))
  await dispatch(groupEvent('👨‍👩‍👧‍👦', 'chat-3'))
  await dispatch(groupEvent('<@robot> ／未知机器人指令', 'chat-4'))
  await dispatch(groupEvent('改枪码 武器名字', 'chat-5'))
  assert.equal(calls.length, before + 1)

  const withEmoji = groupEvent('好😂', 'chat-6')
  withEmoji.d.timestamp = '2026-12-10T00:00:00+08:00'
  await dispatch(withEmoji)
  await dispatch(groupEvent('好，😂！', 'chat-7'))
  const face = '<faceType=1,faceId="307",ext="">'
  await dispatch(groupEvent(face, 'chat-8'))
  await dispatch(groupEvent(`好${face}`, 'chat-9'))
  const rewarded = calls.slice(before + 1)
  assert.deepEqual(
    rewarded.map(call => call.id),
    ['chat-6', 'chat-7', 'chat-9'],
  )
  assert.equal(rewarded[0].sentAt, Date.parse(withEmoji.d.timestamp))
  assert.equal(rewarded[0].contentHash, rewarded[1].contentHash)
  assert.notEqual(rewarded[0].contentHash, rewarded[2].contentHash)
  for (const call of rewarded) {
    assert.equal(call.action, 'chat-reward')
    assert.match(call.contentHash, /^[a-f0-9]{64}$/)
    assert.equal(call.content, undefined)
  }
  assert.equal(replies.length, 10)

  const unboundPick = groupEvent('<@bot> /星尘竞猜 2400781 B 50', 'unbound-1')
  unboundPick.d.mentions = [{ is_you: true }]
  await dispatch(unboundPick)
  assert.deepEqual(replies.at(-1).data, {
    content: bindingHint,
    msg_type: 0,
    msg_id: 'unbound-1',
    msg_seq: 1,
  })
  rejectPredictionReply = true
  const beforeFallback = replies.length
  unboundPick.d.id = 'unbound-2'
  await dispatch(unboundPick)
  await dispatch(unboundPick)
  assert.deepEqual(
    replies.slice(beforeFallback).map(reply => reply.data),
    [
      { content: bindingHint, msg_type: 0, msg_id: 'unbound-2', msg_seq: 1 },
      { content: bindingHint, msg_type: 0 },
    ],
  )
  assert.equal(
    calls.filter(call => call.action === 'command' && call.command.kind === 'pro_stardust_pick')
      .length,
    2,
  )

  await dispatch(groupEvent('/随机签到', 'lucky-1'))
  assert.deepEqual(calls.at(-1), {
    group: 'club-group',
    action: 'command',
    member: 'member',
    command: { kind: 'lucky_check_in' },
  })
  assert.deepEqual(replies.at(-1).data, {
    content: '网站返回的签到状态',
    msg_type: 0,
    msg_id: 'lucky-1',
    msg_seq: 1,
  })
  const checkinHelp = replies.length
  await dispatch({
    id: 'INTERACTION_CREATE:ev2',
    t: 'INTERACTION_CREATE',
    d: {
      id: 'ev2',
      type: 11,
      chat_type: 1,
      group_openid: 'club-group',
      data: { resolved: { button_data: 'help:checkin' } },
    },
  })
  assert.equal(replies[checkinHelp].path, '/interactions/ev2')
  assert.match(replies[checkinHelp + 1].data.markdown.content, /777 超级大奖/)
  assert.match(replies[checkinHelp + 1].data.markdown.content, /消耗 1 张补签卡/)
  assert.match(replies[checkinHelp + 1].data.markdown.content, /花费 288 星尘购买 1 张补签卡/)
  await dispatch(groupEvent('/补签', 'makeup-1'))
  assert.deepEqual(calls.at(-1).command, { kind: 'makeup_check_in' })
  await dispatch(groupEvent('/购买补签卡', 'buy-makeup-1'))
  assert.deepEqual(calls.at(-1).command, { kind: 'buy_makeup_card' })
  await dispatch(groupEvent('/星尘', 'wallet-1'))
  assert.deepEqual(calls.at(-1).command, { kind: 'stardust' })
  assert.equal(replies.at(-1).data.content, '今日发言奖励：5 / 100 星尘')
  assert.deepEqual(
    panelChecks,
    ['command-panel-version'],
    'the first official group message checks the panel once per isolate',
  )
  assert.equal(panelRequests.length, 1, 'a failed panel check is not retried in the same isolate')
})

test('QQ command parsing stays in the bot', () => {
  for (const content of ['/竞猜', '<@bot> /猜比分 #10 2：1', '/猜比分 10 2-1', '/榜单']) {
    assert.equal(qqCommand(content), null)
  }
  assert.deepEqual(qqCommand('<@bot> /星尘竞猜 #240 a 50'), {
    kind: 'pro_stardust_pick',
    matchId: 240,
    winnerSide: 'A',
    stake: 50,
  })
  assert.equal(qqCommand(`/星尘竞猜 240 A ${'9'.repeat(350)}`).stake, Number.MAX_SAFE_INTEGER)
  assert.deepEqual(qqCommand('/星尘竞猜 240 2:1 10'), { kind: 'pro_stardust_help' })
})
