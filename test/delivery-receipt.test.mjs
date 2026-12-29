import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import test from 'node:test'
import {
  formatMarkdownPlainText,
  readQqMessageReceipt,
  sendQqGroupImageWithReceipt,
  sendQqGroupMarkdownWithImageBytesReceipt,
  sendQqGroupMarkdownWithImageReceipt,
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

const SAMPLE_JPEG_1280X720 = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff,
  0xd9,
])

test('formatMarkdownPlainText escapes markdown syntax while keeping URLs clickable', () => {
  const input = [
    '# 重要通知 *请务必阅读* _下划线_ ~~删除线~~',
    '- 第一条：[不要变链接](foo) `code` > 引用',
    '1. 官网：https://cn.nbtesportsclub.online/news/spring_2026。',
  ].join('\n')
  assert.equal(
    formatMarkdownPlainText(input),
    [
      '\\# 重要通知 \\*请务必阅读\\* \\_下划线\\_ \\~\\~删除线\\~\\~',
      '\\- 第一条：\\[不要变链接\\]\\(foo\\) \\`code\\` \\> 引用',
      '1\\. 官网：<https://cn.nbtesportsclub.online/news/spring_2026>。',
    ].join('\n'),
  )
})

test('sendQqGroupMarkdownWithImageReceipt pre-uploads material, sends single markdown message, and cleans up', async t => {
  const expectedMd5 = createHash('md5').update(SAMPLE_JPEG_1280X720).digest('hex')
  const expectedSha1 = createHash('sha1').update(SAMPLE_JPEG_1280X720).digest('hex')
  const steps = []

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    if (target.hostname === 'i.ytimg.com') {
      steps.push({ step: 'fetch-image', url: target.href })
      return new Response(SAMPLE_JPEG_1280X720, { headers: { 'content-type': 'image/jpeg' } })
    }
    if (target.hostname === 'bots.qq.com') {
      return Response.json({ access_token: 'receipt-test-token', expires_in: 300 })
    }
    if (target.hostname === 'cos.ap-guangzhou.myqcloud.com') {
      steps.push({
        step: 'put-cos',
        method: init.method,
        contentType: init.headers['content-type'],
        hasAuth: 'authorization' in init.headers,
        byteLength: init.body.byteLength,
      })
      return new Response(null, { status: 200, headers: { etag: `"${expectedMd5}"` } })
    }
    const body = init.body ? JSON.parse(init.body) : null
    steps.push({ step: `${init.method} ${target.hostname}${target.pathname}`, body })
    if (target.pathname === '/v2/media-images/prepare') {
      return Response.json({
        upload_id: 'upload_001',
        presigned_url: 'https://cos.ap-guangzhou.myqcloud.com/robot_upload/001',
        expires_in: 3600,
      })
    }
    if (target.pathname === '/v2/media-images/complete') {
      return Response.json({
        image_id: 'img_material_1',
        url: 'qqbot-media://image/v1/token_abc',
        ttl: 7776000,
      })
    }
    if (target.pathname === '/v2/groups/club-group/messages') {
      return Response.json({
        id: 'ROBOT1.0_md_1',
        timestamp: '2026-12-28T14:00:00+08:00',
      })
    }
    if (target.pathname === '/v2/media-images/img_material_1/delete') {
      return Response.json({})
    }
    throw new Error(`Unexpected request: ${target.href}`)
  })

  const receipt = await sendQqGroupMarkdownWithImageReceipt(
    { appId: 'app-id', appSecret: 'app-secret' },
    'club-group',
    '【终末地前瞻】今晚 19:30 *准时开播*\n详情：https://cn.nbtesportsclub.online/live_1',
    'https://i.ytimg.com/vi/Af6lemNXhas/maxresdefault.jpg',
  )
  assert.deepEqual(receipt, {
    messageId: 'ROBOT1.0_md_1',
    timestamp: '2026-12-28T14:00:00+08:00',
  })
  assert.deepEqual(steps, [
    { step: 'fetch-image', url: 'https://i.ytimg.com/vi/Af6lemNXhas/maxresdefault.jpg' },
    {
      step: 'POST api.bot.qq.com/v2/media-images/prepare',
      body: {
        file_name: 'poster.jpg',
        file_size: SAMPLE_JPEG_1280X720.byteLength,
        content_type: 'image/jpeg',
        md5: expectedMd5,
        sha1: expectedSha1,
      },
    },
    {
      step: 'put-cos',
      method: 'PUT',
      contentType: 'image/jpeg',
      hasAuth: false,
      byteLength: SAMPLE_JPEG_1280X720.byteLength,
    },
    {
      step: 'POST api.bot.qq.com/v2/media-images/complete',
      body: { upload_id: 'upload_001', md5: expectedMd5 },
    },
    {
      step: 'POST api.sgroup.qq.com/v2/groups/club-group/messages',
      body: {
        msg_type: 2,
        markdown: {
          content:
            '【终末地前瞻】今晚 19:30 \\*准时开播\\*\n详情：<https://cn.nbtesportsclub.online/live_1>\n\n![海报 #1280px #720px](qqbot-media://image/v1/token_abc)',
        },
      },
    },
    { step: 'DELETE api.bot.qq.com/v2/media-images/img_material_1/delete', body: null },
  ])
})

test('sendQqGroupMarkdownWithImageReceipt evicts oldest material on 40035007 quota error and validates group on RPC', async t => {
  let prepareCalls = 0
  const deletedIds = []

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    if (target.hostname === 'cn.nbtesportsclub.online') {
      return new Response(SAMPLE_JPEG_1280X720, { headers: { 'content-type': 'image/jpeg' } })
    }
    if (target.hostname === 'bots.qq.com') {
      return Response.json({ access_token: 'receipt-test-token', expires_in: 300 })
    }
    if (target.hostname === 'cos.ap-guangzhou.myqcloud.com') {
      return new Response(null, { status: 200 })
    }
    if (target.pathname === '/v2/media-images/prepare') {
      prepareCalls += 1
      if (prepareCalls === 1) {
        return Response.json({ code: 40035007, message: 'quota exceeded' }, { status: 400 })
      }
      return Response.json({
        upload_id: 'upload_002',
        presigned_url: 'https://cos.ap-guangzhou.myqcloud.com/robot_upload/002',
        expires_in: 3600,
      })
    }
    if (target.pathname === '/v2/media-images' && init.method === 'GET') {
      return Response.json({
        images: [
          { image_id: 'img_newer', created_at: 200 },
          { image_id: 'img_oldest', created_at: 100 },
        ],
        next_cursor: '',
        total: 100,
      })
    }
    if (target.pathname.endsWith('/delete') && init.method === 'DELETE') {
      deletedIds.push(target.pathname.split('/')[3])
      return Response.json({})
    }
    if (target.pathname === '/v2/media-images/complete') {
      return Response.json({
        image_id: 'img_new',
        url: 'qqbot-media://image/v1/token_new',
        ttl: 7776000,
      })
    }
    if (target.pathname === '/v2/groups/club-group/messages') {
      return Response.json({ id: 'ROBOT1.0_md_2', timestamp: '2026-12-28T14:05:00+08:00' })
    }
    throw new Error(`Unexpected request: ${target.href}`)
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
    delivery.sendGroupMessageWithImage('wrong-group', 'hello', 'https://cn.nbtesportsclub.online/p.jpg'),
    /QQ delivery group not configured/,
  )
  assert.equal(prepareCalls, 0)

  const receipt = await delivery.sendGroupMessageWithImage(
    'club-group',
    '配额满自动清理测试',
    'https://cn.nbtesportsclub.online/p.jpg',
  )
  assert.equal(prepareCalls, 2)
  assert.deepEqual(deletedIds, ['img_oldest', 'img_new'])
  assert.deepEqual(receipt, {
    messageId: 'ROBOT1.0_md_2',
    timestamp: '2026-12-28T14:05:00+08:00',
  })
})

test('sendQqGroupMarkdownWithImageBytesReceipt and RPC upload inline bytes without fetching origin URL', async t => {
  const expectedMd5 = createHash('md5').update(SAMPLE_JPEG_1280X720).digest('hex')
  const expectedSha1 = createHash('sha1').update(SAMPLE_JPEG_1280X720).digest('hex')
  const steps = []

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    if (target.hostname === 'bots.qq.com') {
      return Response.json({ access_token: 'receipt-test-token', expires_in: 300 })
    }
    if (target.hostname === 'cos.ap-guangzhou.myqcloud.com') {
      steps.push({ step: 'put-cos', contentType: init.headers['content-type'] })
      return new Response(null, { status: 200, headers: { etag: `"${expectedMd5}"` } })
    }
    const body = init.body ? JSON.parse(init.body) : null
    steps.push({ step: `${init.method} ${target.hostname}${target.pathname}`, body })
    if (target.pathname === '/v2/media-images/prepare') {
      return Response.json({
        upload_id: 'upload_inline_1',
        presigned_url: 'https://cos.ap-guangzhou.myqcloud.com/robot_upload/inline_1',
        expires_in: 3600,
      })
    }
    if (target.pathname === '/v2/media-images/complete') {
      return Response.json({
        image_id: 'img_inline_1',
        url: 'qqbot-media://image/v1/token_inline',
        ttl: 7776000,
      })
    }
    if (target.pathname === '/v2/groups/club-group/messages') {
      return Response.json({ id: 'ROBOT1.0_inline_1', timestamp: '2026-12-30T00:10:00+08:00' })
    }
    if (target.pathname === '/v2/media-images/img_inline_1/delete') {
      return Response.json({})
    }
    throw new Error(`Unexpected request: ${target.href}`)
  })

  await assert.rejects(
    sendQqGroupMarkdownWithImageBytesReceipt(
      { appId: 'app-id', appSecret: 'app-secret' },
      'club-group',
      'bad image',
      new TextEncoder().encode('<html>403</html>'),
    ),
    /supported image/,
  )
  assert.equal(steps.length, 0)

  const delivery = new QqDelivery(
    {},
    {
      QQ_BOT_APP_ID: 'app-id',
      QQ_BOT_APP_SECRET: 'app-secret',
      QQ_BOT_ALLOWED_GROUP_OPEN_ID: 'club-group',
    },
  )
  await assert.rejects(
    delivery.sendGroupMessageWithImageBytes('other-group', 'hello', SAMPLE_JPEG_1280X720.buffer),
    /QQ delivery group not configured/,
  )
  assert.equal(steps.length, 0)

  const receipt = await delivery.sendGroupMessageWithImageBytes(
    'club-group',
    'HLTV Top 20 #14 HeavyGod',
    SAMPLE_JPEG_1280X720.buffer,
  )
  assert.deepEqual(receipt, {
    messageId: 'ROBOT1.0_inline_1',
    timestamp: '2026-12-30T00:10:00+08:00',
  })
  assert.deepEqual(steps, [
    {
      step: 'POST api.bot.qq.com/v2/media-images/prepare',
      body: {
        file_name: 'poster.jpg',
        file_size: SAMPLE_JPEG_1280X720.byteLength,
        content_type: 'image/jpeg',
        md5: expectedMd5,
        sha1: expectedSha1,
      },
    },
    { step: 'put-cos', contentType: 'image/jpeg' },
    {
      step: 'POST api.bot.qq.com/v2/media-images/complete',
      body: { upload_id: 'upload_inline_1', md5: expectedMd5 },
    },
    {
      step: 'POST api.sgroup.qq.com/v2/groups/club-group/messages',
      body: {
        msg_type: 2,
        markdown: {
          content:
            'HLTV Top 20 \\#14 HeavyGod\n\n![海报 #1280px #720px](qqbot-media://image/v1/token_inline)',
        },
      },
    },
    { step: 'DELETE api.bot.qq.com/v2/media-images/img_inline_1/delete', body: null },
  ])
})
