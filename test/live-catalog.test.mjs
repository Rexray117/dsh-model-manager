import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createLiveCatalog, mergeLiveCatalog, normalizeLiveModels } from '../live-catalog.js'

function tempHome() {
  return mkdtempSync(path.join(tmpdir(), 'mm-live-'))
}

function writeCredential(home, keyEnv, value) {
  mkdirSync(home, { recursive: true })
  writeFileSync(path.join(home, '.credentials.yaml'), `refs:\n  ${keyEnv}: ${value}\n`, 'utf8')
}

const INSTALLED = [
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1017', hidden: false, dead: false, free: false, installed: true },
  { id: 'grok-4.7', name: 'Grok 4.7', hidden: true, dead: false, free: false, installed: true },
  { id: 'old-model', name: 'Old Model', hidden: true, dead: false, free: false, installed: true },
]

const LIVE_PAYLOAD = {
  data: [
    {
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash 1214',
      canonical_id: 'deepseek/deepseek-v4.1-flash-1214',
      type: 'chat',
      description: 'December 14 update',
      last_updated: '2026-12-14',
      modalities: { input: ['text', 'image/png'], output: ['text'] },
    },
    { id: 'muse-ember-1.1', name: 'Muse Ember 1.1', canonical_id: 'meta/muse-ember-1.1', type: 'chat', modalities: { input: ['text'], output: ['text'] } },
    { id: 'text-embedding-3-small', name: 'text-embedding-3-small', type: 'embedding' },
    { id: 'gemini-decision-2', name: 'Gemini Decision 2', type: 'decision' },
  ],
}

test('normalizeLiveModels keeps chat models and drops embeddings/decisions', () => {
  const models = normalizeLiveModels('opencode-go', LIVE_PAYLOAD)
  assert.deepEqual(models.map((model) => model.id), ['deepseek-v4.1-flash', 'muse-ember-1.1'])
  assert.equal(models[0].name, 'DeepSeek V4.1 Flash 1214')
  assert.equal(models[0].canonicalId, 'deepseek/deepseek-v4.1-flash-1214')
  assert.deepEqual(models[0].inputModalities, ['text', 'image'])
  assert.equal(models[1].canonicalId, 'meta/muse-ember-1.1')
})

test('DeepSeek-style payload without type/name keeps ids and assumes chat', () => {
  const models = normalizeLiveModels('deepseek', { object: 'list', data: [{ id: 'deepseek-flash', object: 'model', owned_by: 'deepseek' }] })
  assert.equal(models.length, 1)
  assert.equal(models[0].name, null)
  assert.equal(models[0].canonicalId, null)
})

test('mergeLiveCatalog refreshes names, marks offline and appends live-only models read-only', () => {
  const live = { ok: true, label: 'OpenCode Go', endpoint: 'https://example.test/models', at: 123, models: normalizeLiveModels('opencode-go', LIVE_PAYLOAD) }
  const { list, live: meta } = mergeLiveCatalog({ list: INSTALLED, live })
  const byId = new Map(list.map((model) => [model.id, model]))

  assert.equal(byId.get('deepseek-v4.1-flash').name, 'DeepSeek V4.1 Flash 1214')
  assert.equal(byId.get('deepseek-v4.1-flash').installed, true)
  assert.equal(byId.get('deepseek-v4.1-flash').offline, false)
  assert.equal(byId.get('deepseek-v4.1-flash').description, 'December 14 update')
  assert.deepEqual(byId.get('deepseek-v4.1-flash').inputModalities, ['text', 'image'])

  assert.equal(byId.get('grok-4.7').offline, true)
  assert.equal(byId.get('grok-4.7').installed, true)
  assert.equal(byId.get('grok-4.7').hidden, true)
  assert.equal(byId.get('old-model').offline, true)

  const added = byId.get('muse-ember-1.1')
  assert.equal(added.installed, false)
  assert.equal(added.hidden, false)
  assert.equal(added.live, true)
  assert.equal(added.name, 'Muse Ember 1.1')
  assert.equal(added.description, null)
  // embeddings / decisions never reached the overlay
  assert.equal(byId.has('text-embedding-3-small'), false)
  assert.equal(meta.ok, true)
  assert.equal(meta.total, 2)
  assert.equal(meta.added, 1)
  assert.equal(meta.offline, 2)
  // original input list is not mutated
  assert.equal(INSTALLED[0].name, 'DeepSeek V4.1 Flash 1017')
})

test('mergeLiveCatalog leaves the installed catalog untouched on failure and reports why', () => {
  const { list, live } = mergeLiveCatalog({ list: INSTALLED, live: { ok: false, error: 'http-429', label: 'OpenCode Go', endpoint: 'https://example.test/models', at: 5 } })
  assert.equal(list, INSTALLED)
  assert.equal(list[0].name, 'DeepSeek V4.1 Flash 1017')
  assert.equal(live.ok, false)
  assert.equal(live.error, 'http-429')
})

test('createLiveCatalog: credential, auth header, TTL cache, force refresh and failure fallback', async () => {
  const home = tempHome()
  try {
    writeCredential(home, 'OPENCODE_GO_API_KEY', 'sk-test-key')
    let clock = 1_000_000
    const calls = []
    let fail = false
    const fetchImpl = async (url, init) => {
      calls.push({ url, auth: init.headers.authorization })
      if (fail) throw new Error('network down')
      return { ok: true, status: 200, json: async () => LIVE_PAYLOAD }
    }
    const catalog = createLiveCatalog({ home, fetchImpl, now: () => clock })

    const first = await catalog.snapshot('opencode-go')
    assert.equal(first.ok, true)
    assert.equal(first.models.length, 2)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].auth, 'Bearer sk-test-key')
    assert.match(calls[0].url, /opencode\.ai\/zen\/go\/v1\/models$/)

    clock += 5 * 60 * 1000
    await catalog.snapshot('opencode-go')
    assert.equal(calls.length, 1, 'within TTL the vendor is not called again')

    await catalog.snapshot('opencode-go', { force: true })
    assert.equal(calls.length, 2, 'force bypasses the TTL cache')

    clock += 11 * 60 * 1000
    fail = true
    const failed = await catalog.snapshot('opencode-go')
    assert.equal(failed.ok, false)
    assert.equal(failed.error, 'network down')
    assert.equal(calls.length, 3)

    fail = false
    clock += 30 * 1000
    await catalog.snapshot('opencode-go')
    assert.equal(calls.length, 3, 'failures are cached briefly to avoid hammering')

    clock += 40 * 1000
    const recovered = await catalog.snapshot('opencode-go')
    assert.equal(recovered.ok, true)
    assert.equal(calls.length, 4)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('createLiveCatalog: missing credential degrades cleanly and unknown providers return null', async () => {
  const home = tempHome()
  try {
    let called = 0
    const catalog = createLiveCatalog({ home, fetchImpl: async () => { called += 1; throw new Error('must not be called') } })
    const result = await catalog.snapshot('opencode-go')
    assert.equal(result.ok, false)
    assert.equal(result.error, 'no-credential')
    assert.equal(called, 0)
    assert.equal(await catalog.snapshot('some-other-provider'), null)
    assert.equal(catalog.has('deepseek'), true)
    assert.equal(catalog.has('qoder'), false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
