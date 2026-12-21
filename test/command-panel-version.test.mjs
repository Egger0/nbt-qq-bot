import assert from 'node:assert/strict'
import test from 'node:test'
import { syncChangedQqGroupCommandPanel } from '../src/qq-command-panel.ts'

test('syncs the command panel only when its content version changes', async t => {
  const panelRequests = []
  let panel = null
  let failPanels = false
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url).endsWith('/getAppAccessToken'))
      return Response.json({ access_token: 'token', expires_in: 300 })
    panelRequests.push(`${init.method} ${new URL(url).pathname}`)
    if (failPanels) return Response.json({ err_code: 500 }, { status: 500 })
    if (String(url).includes('/panels?scope=group'))
      return Response.json({ records: panel ? [{ panel_id: 'panel-1', panel }] : [] })
    if (init.method === 'POST') {
      panel = JSON.parse(init.body).panel
      return Response.json({ panel_id: 'panel-1' })
    }
    if (init.method === 'PUT') {
      panel = JSON.parse(init.body).panel ?? panel
      return Response.json({})
    }
    return Response.json({ target_type: 'specific', group_openids: ['group-1'], panel })
  })
  const saved = new Map()
  const store = {
    get: async key => saved.get(key) ?? null,
    put: async (key, value) => void saved.set(key, value),
  }
  const config = { appId: 'app', appSecret: 'secret', allowedGroupOpenId: 'group-1' }

  failPanels = true
  await assert.rejects(syncChangedQqGroupCommandPanel(config, store), { status: 500 })
  assert.equal(saved.size, 0, 'a failed sync leaves the version unrecorded')

  failPanels = false
  assert.equal(await syncChangedQqGroupCommandPanel(config, store), 'created')
  assert.equal(saved.size, 1)

  panelRequests.length = 0
  assert.equal(await syncChangedQqGroupCommandPanel(config, store), 'unchanged')
  assert.deepEqual(panelRequests, [], 'an unchanged panel makes no QQ request')

  const [key] = saved.keys()
  saved.set(key, 'previous-version')
  assert.equal(await syncChangedQqGroupCommandPanel(config, store), 'updated')
  assert.ok(panelRequests.length > 0, 'a changed version calls QQ again')
  assert.notEqual(saved.get(key), 'previous-version')
})
