/**
 * Live catalog calibration for the Model Manager.
 *
 * DSH serves pi-ai routes from the catalog bundled in its installed `pi-ai`
 * package. That snapshot goes stale as soon as a vendor repoints an alias to a
 * newer model build or adds/retires models: the picker then keeps showing the
 * old display name, and the Model Manager cannot tell an old model from one
 * that is no longer served.
 *
 * This module asks the vendor's own models endpoint (best effort, short cache)
 * and lets the caller overlay the answer on top of the installed catalog:
 *
 *   - an installed model that is still online gets its live display name,
 *     canonical id and release description;
 *   - an installed model that is no longer listed by the vendor is marked
 *     `offline` (still visible, still toggleable — the installed catalog is the
 *     source of truth for what can be routed);
 *   - a model the vendor lists but the installed catalog does not know is
 *     appended read-only (`installed: false`), so the page can show that the
 *     vendor moved without pretending DSH can call that id.
 *
 * Failures never break the page: the snapshot reports `ok: false` and the
 * caller keeps the installed catalog untouched.
 */

import { readApiKey } from './opencode-plan.js'

/** Providers with a models endpoint we can calibrate against. */
export const LIVE_SOURCES = {
  'opencode-go': {
    label: 'OpenCode Go',
    url: 'https://opencode.ai/zen/go/v1/models',
    keyEnv: 'OPENCODE_GO_API_KEY',
  },
  deepseek: {
    label: 'DeepSeek 官方',
    url: 'https://api.deepseek.com/models',
    keyEnv: 'DEEPSEEK_API_KEY',
  },
}

const CACHE_MS = 10 * 60 * 1000
const FAIL_CACHE_MS = 60 * 1000
const TIMEOUT_MS = 12 * 1000

function normalizeModalities(raw) {
  if (!Array.isArray(raw)) return []
  const set = new Set()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    if (item === 'text') set.add('text')
    else if (item.startsWith('image/')) set.add('image')
  }
  return [...set]
}

/**
 * Turn an OpenAI-style `/models` payload into the small shape the overlay
 * needs. Only chat models are kept: embedding / decision models cannot be
 * selected as a conversation model and would only add noise.
 */
export function normalizeLiveModels(provider, payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : []
  const out = []
  const seen = new Set()
  for (const item of rows) {
    if (item === null || typeof item !== 'object') continue
    if (typeof item.id !== 'string' || item.id === '' || seen.has(item.id)) continue
    // OpenCode annotates every entry with `type`; DeepSeek's list has none and
    // only serves chat models.
    const type = typeof item.type === 'string' ? item.type : provider === 'deepseek' ? 'chat' : ''
    if (type !== '' && type !== 'chat') continue
    seen.add(item.id)
    const rawName = typeof item.name === 'string' ? item.name.trim() : ''
    out.push({
      id: item.id,
      name: rawName !== '' && rawName !== item.id ? rawName : null,
      canonicalId: typeof item.canonical_id === 'string'
        ? item.canonical_id
        : typeof item.canonicalId === 'string' ? item.canonicalId : null,
      description: typeof item.description === 'string' && item.description.trim() !== '' ? item.description.trim() : null,
      lastUpdated: typeof item.last_updated === 'string'
        ? item.last_updated
        : typeof item.lastUpdated === 'string' ? item.lastUpdated : null,
      inputModalities: normalizeModalities(item.modalities?.input),
    })
  }
  return out
}

/**
 * Create the cached live-catalog client. One instance per Host plugin apply.
 * `fetchImpl` / `now` are injectable for tests.
 */
export function createLiveCatalog({ home, sources = LIVE_SOURCES, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const cache = new Map()
  const inFlight = new Map()

  async function query(provider, source) {
    const key = readApiKey(home, source.keyEnv)
    if (key === null || key === '') return { ok: false, error: 'no-credential', models: [] }
    if (typeof fetchImpl !== 'function') return { ok: false, error: 'fetch-unavailable', models: [] }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      const response = await fetchImpl(source.url, {
        method: 'GET',
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
        signal: controller.signal,
      })
      const body = await response.json().catch(() => null)
      if (response.ok !== true) return { ok: false, error: `http-${response.status}`, models: [] }
      const models = normalizeLiveModels(provider, body)
      if (models.length === 0) return { ok: false, error: 'empty-response', models: [] }
      return { ok: true, error: null, models }
    } catch (error) {
      const aborted = error?.name === 'AbortError'
      return { ok: false, error: aborted ? 'timeout' : String(error?.message ?? error), models: [] }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    has(provider) {
      return Object.hasOwn(sources, provider)
    },

    /**
     * Latest live snapshot for one provider. Successful answers are cached for
     * ten minutes, failures for one minute so a transient outage recovers on
     * its own without hammering the vendor. `force` bypasses the cache.
     */
    async snapshot(provider, { force = false } = {}) {
      const source = sources[provider]
      if (source === undefined) return null
      const cached = cache.get(provider)
      if (force !== true && cached !== undefined) {
        const ttl = cached.ok ? CACHE_MS : FAIL_CACHE_MS
        if (now() - cached.fetchedAt < ttl) return cached
      }
      if (inFlight.has(provider)) return inFlight.get(provider)
      const pending = query(provider, source)
        .then((result) => {
          const snapshot = {
            ...result,
            provider,
            label: source.label,
            endpoint: source.url,
            fetchedAt: now(),
            at: now(),
          }
          cache.set(provider, snapshot)
          return snapshot
        })
        .finally(() => { inFlight.delete(provider) })
      inFlight.set(provider, pending)
      return pending
    },

    invalidate(provider) {
      if (provider === undefined) cache.clear()
      else cache.delete(provider)
    },
  }
}

/**
 * Overlay a live snapshot on the installed catalog. Pure: returns a new list
 * and the public `live` metadata that `/models` hands to the client.
 *
 * `live === null` (provider has no source) leaves the list untouched and
 * returns `live: null`; `live.ok === false` also leaves it untouched but
 * reports the failure so the page can say it fell back to the installed data.
 */
export function mergeLiveCatalog({ list, live }) {
  if (live === null || live === undefined) return { list, live: null }
  const publicLive = {
    ok: live.ok === true,
    at: live.at ?? null,
    label: live.label ?? null,
    endpoint: live.endpoint ?? null,
    error: live.ok === true ? null : live.error ?? 'unknown',
  }
  if (live.ok !== true) return { list, live: publicLive }

  const byId = new Map(live.models.map((model) => [model.id, model]))
  const seen = new Set()
  const merged = list.map((entry) => {
    const hit = byId.get(entry.id)
    if (hit === undefined) {
      return { ...entry, installed: true, live: false, offline: true, liveName: null, canonicalId: null, lastUpdated: null }
    }
    seen.add(entry.id)
    return {
      ...entry,
      installed: true,
      live: true,
      offline: false,
      name: hit.name ?? entry.name,
      liveName: hit.name ?? null,
      canonicalId: hit.canonicalId ?? null,
      description: entry.description ?? hit.description ?? null,
      inputModalities: (entry.inputModalities ?? []).length > 0 ? entry.inputModalities : hit.inputModalities,
      lastUpdated: hit.lastUpdated ?? null,
    }
  })
  for (const hit of live.models) {
    if (seen.has(hit.id)) continue
    merged.push({
      id: hit.id,
      name: hit.name ?? hit.id,
      hidden: false,
      dead: false,
      free: false,
      // Not in the installed DSH/pi-ai catalog: shown for awareness only. The
      // client disables hiding and defaulting, and the Host rejects it too.
      installed: false,
      live: true,
      offline: false,
      liveName: hit.name ?? null,
      canonicalId: hit.canonicalId ?? null,
      description: hit.description ?? null,
      inputModalities: hit.inputModalities ?? [],
      lastUpdated: hit.lastUpdated ?? null,
      edition: null,
    })
  }
  publicLive.total = live.models.length
  publicLive.added = merged.filter((model) => model.installed === false).length
  publicLive.offline = merged.filter((model) => model.offline === true).length
  return { list: merged, live: publicLive }
}
