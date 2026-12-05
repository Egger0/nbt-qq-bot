import assert from 'node:assert/strict'
import test from 'node:test'
import { readQqMessageReceipt, sendQqGroupMessageWithReceipt } from '../src/qq-bot-api.ts'

test('readQqMessageReceipt extracts message id and timestamp safely', async () => {
  assert.deepEqual(
    await readQqMessageReceipt(
      Response.json({
        id: ' ROBOT1.0_abc123 ',
        timestamp: '2026-12-05T08:00:00+08:00',
        ext_info: { ref_idx: 'ref-1' },
      }),
    ),
    {
      messageId: 'ROBOT1.0_abc123',
      timestamp: '2026-12-05T08:00:00+08:00',
    },
  )

  assert.deepEqual(
    await readQqMessageReceipt(Response.json({ id: 'msg-2', timestamp: 1764892800 })),
    {
      messageId: 'msg-2',
      timestamp: '1764892800',
    },
  )

  assert.deepEqual(await readQqMessageReceipt(Response.json({})), {
    messageId: null,
    timestamp: null,
  })

  assert.deepEqual(await readQqMessageReceipt(new Response('not-json')), {
    messageId: null,
    timestamp: null,
  })
})

test('sendQqGroupMessageWithReceipt returns the QQ API acceptance receipt', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const target = new URL(url)
    if (target.hostname === 'bots.qq.com') {
      return Response.json({
        access_token: 'receipt-test-token',
        expires_in: 300,
      })
    }
    assert.equal(target.pathname, '/v2/groups/club-group/messages')
    return Response.json({
      id: 'ROBOT1.0_notice_1',
      timestamp: '2026-12-05T16:30:00+08:00',
    })
  })

  const receipt = await sendQqGroupMessageWithReceipt(
    { appId: 'app-id', appSecret: 'app-secret' },
    'club-group',
    'test notice',
  )
  assert.deepEqual(receipt, {
    messageId: 'ROBOT1.0_notice_1',
    timestamp: '2026-12-05T16:30:00+08:00',
  })
})
