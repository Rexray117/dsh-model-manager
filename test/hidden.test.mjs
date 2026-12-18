import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHidden } from '../hidden.js'

function fakeEditor(initialConfig) {
  const entry = {
    options: {
      id: 'llm-pi-ai',
      name: '@deepseek-ai/dsh-llm-pi-ai',
      config: structuredClone(initialConfig),
    },
  }
  let edits = 0
  const editor = {
    entries: () => [entry],
    edit: async (target, updater) => {
      assert.equal(target, entry)
      entry.options.config = updater(entry.options.config)
      edits += 1
    },
  }
  return { entry, editor, edits: () => edits }
}

function setup(initialConfig) {
  const home = mkdtempSync(path.join(tmpdir(), 'mm-hidden-'))
  const fake = fakeEditor(initialConfig)
  const ctx = { get: (name) => (name === 'configEditor' ? fake.editor : undefined) }
  const hidden = createHidden(ctx, async () => { throw new Error('channel rpc must not be called') }, home, () => ({}))
  return { home, fake, hidden, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

const PROVIDER = 'opencode-go'
const catalogIds = ['deepseek-v4.1-flash', 'grok-4.7', 'old-model']

test('setHidden preserves a name override on the kept entry', async () => {
  const { fake, hidden, cleanup } = setup({ providers: { [PROVIDER]: { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' }] } } })
  try {
    const applied = await hidden.setHidden(PROVIDER, ['grok-4.7'], 'config', catalogIds)
    assert.deepEqual(applied, ['grok-4.7'])
    const profile = fake.entry.options.config.providers[PROVIDER]
    assert.equal(profile.apiKeyEnv, 'OPENCODE_GO_API_KEY')
    assert.deepEqual(profile.models, [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' }, { id: 'old-model' }])
    assert.deepEqual(hidden.hiddenOf(PROVIDER, 'config', catalogIds), ['grok-4.7'])
  } finally {
    cleanup()
  }
})

test('restore-all keeps customized entries instead of deleting the allowlist', async () => {
  const { fake, hidden, cleanup } = setup({ providers: { [PROVIDER]: { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' }, { id: 'grok-4.7' }, { id: 'old-model' }] } } })
  try {
    await hidden.setHidden(PROVIDER, [], 'config', catalogIds)
    const profile = fake.entry.options.config.providers[PROVIDER]
    assert.deepEqual(profile.models, [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
      { id: 'grok-4.7' },
      { id: 'old-model' },
    ])
    assert.deepEqual(hidden.hiddenOf(PROVIDER, 'config', catalogIds), [])
  } finally {
    cleanup()
  }
})

test('restore-all drops the allowlist when every entry is a bare id', async () => {
  const { fake, hidden, cleanup } = setup({ providers: { [PROVIDER]: { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: [{ id: 'deepseek-v4.1-flash' }, { id: 'grok-4.7' }] } } })
  try {
    await hidden.setHidden(PROVIDER, ['old-model'], 'config', catalogIds)
    let profile = fake.entry.options.config.providers[PROVIDER]
    assert.deepEqual(profile.models, [{ id: 'deepseek-v4.1-flash' }, { id: 'grok-4.7' }])
    await hidden.setHidden(PROVIDER, [], 'config', catalogIds)
    profile = fake.entry.options.config.providers[PROVIDER]
    assert.equal(Object.hasOwn(profile, 'models'), false, 'bare full catalog collapses back to the installed catalog')
    assert.deepEqual(hidden.hiddenOf(PROVIDER, 'config', catalogIds), [])
  } finally {
    cleanup()
  }
})

test('hand-written custom entries survive hide/show and are not counted as hidden', async () => {
  const { fake, hidden, cleanup } = setup({ providers: { [PROVIDER]: { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: [{ id: 'custom-x', name: 'Custom X' }, { id: 'deepseek-v4.1-flash' }] } } })
  try {
    assert.deepEqual(hidden.hiddenOf(PROVIDER, 'config', catalogIds), ['grok-4.7', 'old-model'])
    await hidden.setHidden(PROVIDER, [], 'config', catalogIds)
    const profile = fake.entry.options.config.providers[PROVIDER]
    assert.deepEqual(profile.models, [{ id: 'custom-x', name: 'Custom X' }, { id: 'deepseek-v4.1-flash' }, { id: 'grok-4.7' }, { id: 'old-model' }])
    assert.deepEqual(hidden.hiddenOf(PROVIDER, 'config', catalogIds), [])
  } finally {
    cleanup()
  }
})

test('live-only ids are ignored by setHidden and never enter the allowlist', async () => {
  const { fake, hidden, cleanup } = setup({ providers: { [PROVIDER]: { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: [{ id: 'deepseek-v4.1-flash' }] } } })
  try {
    const applied = await hidden.setHidden(PROVIDER, ['muse-ember-1.1', 'grok-4.7'], 'config', catalogIds)
    assert.deepEqual(applied, ['grok-4.7'])
    const profile = fake.entry.options.config.providers[PROVIDER]
    assert.deepEqual(profile.models, [{ id: 'deepseek-v4.1-flash' }, { id: 'old-model' }])
  } finally {
    cleanup()
  }
})
