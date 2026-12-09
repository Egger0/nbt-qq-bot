import assert from 'node:assert/strict'
import test from 'node:test'
import { sendKookVoice } from '../src/kook-voice.ts'

test('the KOOK voice card shows only trusted member avatars', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const target = new URL(url)
    if (target.pathname.endsWith('/channel/list')) {
      return Response.json({
        code: 0,
        data: {
          items: [{ id: '1', name: '训练 <A>', type: 2, is_category: false }],
          meta: { page_total: 1 },
        },
      })
    }
    return Response.json({
      code: 0,
      data: [
        { id: '1', nickname: '小明 & 队友', avatar: 'https://img.kookapp.cn/avatars/a.png' },
        { id: '2', username: '小王', avatar: 'https://example.com/b.png' },
      ],
    })
  })
  let html
  const browser = {
    async quickAction(_, options) {
      html = options.html
      return new Response(null, { status: 500 })
    },
  }
  await sendKookVoice({}, {}, 'token', browser).catch(() => {})
  assert.match(html, /2 人在线.*1 个活跃频道/)
  assert.match(html, /训练 &lt;A&gt;/)
  assert.match(html, /小明 &amp; 队友/)
  assert.match(html, /<img src="https:\/\/img\.kookapp\.cn\/avatars\/a\.png"/)
  assert.doesNotMatch(html, /example\.com/)
})
