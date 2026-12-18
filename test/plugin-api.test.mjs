import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'

const BUILTIN = [
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1017' },
  { id: 'grok-4.7', name: 'Grok 4.7' },
  { id: 'old-model', name: 'Old Model' },
  { id: 'muse-ember-1.1-free', name: 'Muse Ember 1.1 Free' },
]

const LIVE = {
  data: [
    { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214', canonical_id: 'deepseek/deepseek-v4.1-flash-1214', type: 'chat', description: 'December 14 update', last_updated: '2026-12-14', modalities: { input: ['text', 'image/png'] } },
    { id: 'muse-ember-1.1', name: 'Muse Ember 1.1', canonical_id: 'meta/muse-ember-1.1', type: 'chat', modalities: { input: ['text'] } },
    { id: 'text-embedding-3-small', name: 'text-embedding-3-small', type: 'embedding' },
  ],
}

function callRoute(handler, url, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
    req.url = url
    req.method = method
    const res = {
      status: 0,
      writeHead(status) { this.status = status },
      end(chunk) {
        try {
          resolve({ status: this.status, body: JSON.parse(chunk) })
        } catch (error) {
          reject(error)
        }
      },
    }
    try {
      handler(req, res, { id: 'test-peer' })
    } catch (error) {
      reject(error)
    }
  })
}

function buildHarness({ withName = false } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'mm-plugin-'))
  mkdirSync(home, { recursive: true })
  writeFileSync(
    path.join(home, '.credentials.yaml'),
    'refs:\n  OPENCODE_GO_API_KEY: sk-live-test\n  DEEPSEEK_API_KEY: sk-deepseek-test\n',
    'utf8',
  )
  const profileModels = withName ? [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' }] : [{ id: 'deepseek-v4.1-flash' }]
  const entry = {
    options: {
      id: 'llm-pi-ai',
      name: '@deepseek-ai/dsh-llm-pi-ai',
      config: {
        providers: {
          'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: structuredClone(profileModels) },
          deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' },
        },
      },
    },
  }
  let edits = 0
  const editor = {
    entries: () => [entry],
    edit: async (_target, updater) => {
      entry.options.config = updater(entry.options.config)
      edits += 1
    },
  }
  const llm = {
    listProviders: () => [{ id: 'opencode-go', name: 'OpenCode Go' }, { id: 'deepseek', name: 'DeepSeek' }],
    listConfigurableProviders: () => [
      { provider: 'opencode-go', displayName: 'OpenCode Go', settingsNs: 'llm-pi-ai' },
      { provider: 'deepseek', displayName: 'DeepSeek', settingsNs: 'llm-pi-ai' },
    ],
    listModels: async (provider) => {
      if (provider !== 'opencode-go') return [{ id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash' }]
      const profile = entry.options.config.providers[provider]
      if (!Array.isArray(profile?.models)) return BUILTIN.map((model) => ({ ...model }))
      return profile.models.map((configured) => ({
        id: configured.id,
        name: configured.name ?? BUILTIN.find((model) => model.id === configured.id)?.name ?? configured.id,
      }))
    },
    discoverModels: async (_ns, { provider }) => {
      if (provider !== 'opencode-go') return [{ id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash' }]
      return BUILTIN.map((model) => ({ ...model }))
    },
  }
  let fetchCalls = 0
  let failFetch = false
  const fetchImpl = async (url, init) => {
    fetchCalls += 1
    if (url.endsWith('/zen/go/v1/models')) {
      if (failFetch) throw new Error('network down')
      assert.equal(init.headers.authorization, 'Bearer sk-live-test')
      return { ok: true, status: 200, json: async () => LIVE }
    }
    if (url.endsWith('/models')) {
      assert.equal(init.headers.authorization, 'Bearer sk-deepseek-test')
      return { ok: true, status: 200, json: async () => ({ data: [{ id: 'deepseek-flash' }] }) }
    }
    throw new Error(`unexpected url ${url}`)
  }
  let handler = null
  const ctx = {
    llm,
    get(name) {
      if (name === 'configEditor') return editor
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }), saveSelection: async () => {} }
      return undefined
    },
    inject(_deps, callback) {
      callback({
        webServer: {
          register(options) {
            handler = options.handler
            return () => {}
          },
        },
        effect(fn) {
          return fn()
        },
      })
    },
  }
  return {
    home,
    entry,
    ctx,
    fetchImpl,
    get handler() { return handler },
    get fetchCalls() { return fetchCalls },
    get edits() { return edits },
    setFail(value) { failFetch = value },
    cleanup() { rmSync(home, { recursive: true, force: true }) },
  }
}

test('plugin /models overlays live names, offline markers and read-only new models; caches and forces', async () => {
  const harness = buildHarness()
  const previousHome = process.env.DSH_HOME
  const previousKey = process.env.OPENCODE_GO_API_KEY
  const previousFetch = globalThis.fetch
  delete process.env.OPENCODE_GO_API_KEY
  process.env.DSH_HOME = harness.home
  globalThis.fetch = harness.fetchImpl
  try {
    apply(harness.ctx)
    assert.equal(typeof harness.handler, 'function', 'webServer route registered')

    const first = await callRoute(harness.handler, '/api/model-manager/models?provider=opencode-go')
    assert.equal(first.status, 200)
    const value = first.body.value
    assert.equal(first.body.ok, true)
    assert.equal(value.live.ok, true)
    assert.equal(value.live.total, 2)
    assert.equal(value.live.added, 1)
    assert.equal(value.live.offline, 3)
    assert.equal(value.models.length, 5)
    const byId = Object.fromEntries(value.models.map((model) => [model.id, model]))
    assert.equal(byId['deepseek-v4.1-flash'].name, 'DeepSeek V4.1 Flash 1214')
    assert.equal(byId['deepseek-v4.1-flash'].offline, false)
    assert.equal(byId['deepseek-v4.1-flash'].live, true)
    assert.equal(byId['grok-4.7'].offline, true)
    assert.equal(byId['old-model'].offline, true)
    assert.equal(byId['muse-ember-1.1-free'].offline, true)
    assert.equal(byId['muse-ember-1.1'].installed, false)
    assert.equal(byId['muse-ember-1.1'].live, true)
    assert.deepEqual([...value.hidden].sort(), ['grok-4.7', 'muse-ember-1.1-free', 'old-model'])
    assert.equal(harness.fetchCalls, 1)

    const cached = await callRoute(harness.handler, '/api/model-manager/models?provider=opencode-go')
    assert.equal(cached.status, 200)
    assert.equal(harness.fetchCalls, 1, 'second GET is served from the live cache')

    const forced = await callRoute(harness.handler, '/api/model-manager/models?provider=opencode-go&live=1')
    assert.equal(forced.status, 200)
    assert.equal(harness.fetchCalls, 2, 'live=1 forces a fresh upstream request')

    const hide = await callRoute(harness.handler, '/api/model-manager/hidden', { method: 'POST', body: { provider: 'opencode-go', hidden: ['grok-4.7'] } })
    assert.equal(hide.status, 200)
    assert.deepEqual(hide.body.value.hidden, ['grok-4.7'])
    assert.deepEqual(harness.entry.options.config.providers['opencode-go'].models, [
      { id: 'deepseek-v4.1-flash' },
      { id: 'old-model' },
      { id: 'muse-ember-1.1-free' },
    ])
    assert.equal(harness.edits, 1)

    const hideLiveOnly = await callRoute(harness.handler, '/api/model-manager/hidden', { method: 'POST', body: { provider: 'opencode-go', hidden: ['muse-ember-1.1', 'old-model'] } })
    assert.equal(hideLiveOnly.status, 200)
    assert.deepEqual(hideLiveOnly.body.value.hidden, ['old-model'])
    assert.deepEqual(harness.entry.options.config.providers['opencode-go'].models, [
      { id: 'deepseek-v4.1-flash' },
      { id: 'muse-ember-1.1-free' },
      { id: 'grok-4.7' },
    ])

    const offlineView = await callRoute(harness.handler, '/api/model-manager/models?provider=opencode-go')
    assert.equal(offlineView.status, 200)
    const offlineValue = offlineView.body.value
    assert.equal(harness.fetchCalls, 2, 'hide mutation does not trigger an upstream call')
    assert.deepEqual([...offlineValue.hidden].sort(), ['old-model'])

    harness.setFail(true)
    const failed = await callRoute(harness.handler, '/api/model-manager/models?provider=opencode-go&live=1')
    assert.equal(failed.status, 200)
    const failedValue = failed.body.value
    assert.equal(failedValue.live.ok, false)
    assert.equal(failedValue.live.error, 'network down')
    assert.equal(failedValue.models.some((model) => model.id === 'muse-ember-1.1'), false, 'live-only ids disappear while upstream is failing')
    assert.equal(failedValue.models.find((model) => model.id === 'deepseek-v4.1-flash').name, 'DeepSeek V4.1 Flash 1017')
  } finally {
    globalThis.fetch = previousFetch
    process.env.DSH_HOME = previousHome
    if (previousKey === undefined) delete process.env.OPENCODE_GO_API_KEY
    else process.env.OPENCODE_GO_API_KEY = previousKey
    harness.cleanup()
  }
})
