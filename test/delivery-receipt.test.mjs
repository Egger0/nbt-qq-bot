import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import {
  readQqMessageReceipt,
  sendQqGroupImageWithReceipt,
  sendQqGroupMessageWithReceipt,
} from '../src/qq-bot-api.ts'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return {
        url: 'data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } }',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { QqDelivery } = await import('../src/worker.ts')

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

const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])

test('sendQqGroupImageWithReceipt fetches image, uploads base64 file_data, then sends msg_type 7', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    if (target.hostname === 'i.ytimg.com') {
      return new Response(SAMPLE_JPEG, { headers: { 'content-type': 'image/jpeg' } })
    }
    if (target.hostname === 'bots.qq.com') {
      return Response.json({
        access_token: 'receipt-test-token',
        expires_in: 300,
      })
    }
    requests.push({
      pathname: target.pathname,
      method: init.method,
      body: JSON.parse(init.body),
    })
    if (target.pathname.endsWith('/files')) {
      return Response.json({ file_info: 'file-info-poster-1' })
    }
    return Response.json({
      id: 'ROBOT1.0_image_1',
      timestamp: '2026-12-28T12:00:00+08:00',
    })
  })

  const receipt = await sendQqGroupImageWithReceipt(
    { appId: 'app-id', appSecret: 'app-secret' },
    'club-group',
    'https://i.ytimg.com/vi/Af6lemNXhas/maxresdefault.jpg',
  )
  assert.deepEqual(requests, [
    {
      pathname: '/v2/groups/club-group/files',
      method: 'POST',
      body: {
        file_type: 1,
        file_name: 'poster.jpg',
        file_data: Buffer.from(SAMPLE_JPEG).toString('base64'),
        srv_send_msg: false,
      },
    },
    {
      pathname: '/v2/groups/club-group/messages',
      method: 'POST',
      body: {
        msg_type: 7,
        media: { file_info: 'file-info-poster-1' },
      },
    },
  ])
  assert.deepEqual(receipt, {
    messageId: 'ROBOT1.0_image_1',
    timestamp: '2026-12-28T12:00:00+08:00',
  })
})

test('sendQqGroupImageWithReceipt rejects fetch errors, non-images, oversized files, and missing file_info', async t => {
  const qqPaths = []
  let mode = 'missing-file-info'
  t.mock.method(globalThis, 'fetch', async url => {
    const target = new URL(url)
    if (target.hostname === 'cn.nbtesportsclub.online') {
      if (mode === 'http-404') return new Response('not found', { status: 404 })
      if (mode === 'html') return new Response('<html>oops</html>', { status: 200 })
      if (mode === 'oversized') {
        return new Response(new Uint8Array(16), {
          headers: { 'content-length': String(6 * 1024 * 1024) },
        })
      }
      return new Response(SAMPLE_PNG, { headers: { 'content-type': 'image/png' } })
    }
    if (target.hostname === 'bots.qq.com') {
      return Response.json({
        access_token: 'receipt-test-token',
        expires_in: 300,
      })
    }
    qqPaths.push(target.pathname)
    return Response.json({ file_uuid: 'missing-info' })
  })

  mode = 'http-404'
  await assert.rejects(
    sendQqGroupImageWithReceipt(
      { appId: 'app-id', appSecret: 'app-secret' },
      'club-group',
      'https://cn.nbtesportsclub.online/poster.png',
    ),
    /Image fetch failed with 404/,
  )

  mode = 'html'
  await assert.rejects(
    sendQqGroupImageWithReceipt(
      { appId: 'app-id', appSecret: 'app-secret' },
      'club-group',
      'https://cn.nbtesportsclub.online/poster.png',
    ),
    /supported image/,
  )

  mode = 'oversized'
  await assert.rejects(
    sendQqGroupImageWithReceipt(
      { appId: 'app-id', appSecret: 'app-secret' },
      'club-group',
      'https://cn.nbtesportsclub.online/poster.png',
    ),
    /byte limit/,
  )
  assert.deepEqual(qqPaths, [])

  mode = 'missing-file-info'
  await assert.rejects(
    sendQqGroupImageWithReceipt(
      { appId: 'app-id', appSecret: 'app-secret' },
      'club-group',
      'https://cn.nbtesportsclub.online/poster.png',
    ),
    /file_info/,
  )
  assert.deepEqual(qqPaths, ['/v2/groups/club-group/files'])
})

test('QqDelivery.sendGroupImage validates allowed group and returns receipt', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async url => {
    const target = new URL(url)
    if (target.hostname === 'cn.nbtesportsclub.online') {
      return new Response(SAMPLE_PNG, { headers: { 'content-type': 'image/png' } })
    }
    if (target.hostname === 'bots.qq.com') {
      return Response.json({
        access_token: 'receipt-test-token',
        expires_in: 300,
      })
    }
    requests.push(target.pathname)
    if (target.pathname.endsWith('/files')) {
      return Response.json({ file_info: 'file-info-rpc-1' })
    }
    return Response.json({
      id: 'ROBOT1.0_rpc_image_1',
      timestamp: '2026-12-28T12:05:00+08:00',
    })
  })

  const delivery = new QqDelivery(
    {},
    {
      QQ_BOT_APP_ID: 'app-id',
      QQ_BOT_APP_SECRET: 'app-secret',
      QQ_BOT_ALLOWED_GROUP_OPEN_ID: 'club-group',
    },
  )

  await assert.rejects(
    delivery.sendGroupImage('other-group', 'https://cn.nbtesportsclub.online/poster.png'),
    /QQ delivery group not configured/,
  )
  assert.equal(requests.length, 0)

  const unconfigured = new QqDelivery({}, {})
  await assert.rejects(
    unconfigured.sendGroupImage('club-group', 'https://cn.nbtesportsclub.online/poster.png'),
    /QQ delivery group not configured/,
  )
  assert.equal(requests.length, 0)

  const receipt = await delivery.sendGroupImage(
    'club-group',
    'https://cn.nbtesportsclub.online/poster.png',
  )
  assert.deepEqual(requests, ['/v2/groups/club-group/files', '/v2/groups/club-group/messages'])
  assert.deepEqual(receipt, {
    messageId: 'ROBOT1.0_rpc_image_1',
    timestamp: '2026-12-28T12:05:00+08:00',
  })
})
