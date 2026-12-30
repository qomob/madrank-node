import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanClaudeCode } from '../src/sources/claude-code.mjs'
import { scanCodex } from '../src/sources/codex.mjs'
import { mergeDays, dayTotal, composeDaysWire, selectPendingDays } from '../src/aggregate.mjs'
import { parseRaceMe, uploadDays } from '../src/sync.mjs'
import { isValidShareToken, buildShareUrl, buildShareText, whoamiEndpointFrom, siteOriginFrom } from '../src/share.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'madrank-node-test-'))

const claudeLine = (over = {}) => JSON.stringify({
  type: 'assistant',
  uuid: over.uuid ?? crypto.randomUUID(),
  isSidechain: over.sidechain ?? false,
  timestamp: over.ts ?? '2026-09-01T10:00:00.000Z',
  message: {
    model: over.model ?? 'claude-sonnet-4-5',
    usage: {
      input_tokens: over.input ?? 1000,
      cache_creation_input_tokens: over.cw ?? 200,
      cache_read_input_tokens: over.cr ?? 5000,
      output_tokens: over.output ?? 300,
    },
  },
})

test('claude-code: buckets, dedupe, sidechain counted, junk skipped', () => {
  const dir = tmp()
  mkdirSync(join(dir, 'proj-a'), { recursive: true })
  const dupUuid = crypto.randomUUID()
  const lines = [
    '{"type":"permission-mode","permissionMode":"default"}',
    claudeLine({ uuid: dupUuid, input: 1000, output: 300, ts: '2026-09-01T10:00:00.000Z' }),
    claudeLine({ uuid: dupUuid, input: 1000, output: 300, ts: '2026-09-01T10:00:00.000Z' }), // 重放:同 uuid
    claudeLine({ input: 10, output: 20, cw: 0, cr: 0, model: 'claude-opus-4-6', ts: '2026-09-02T23:59:59.999Z' }),
    claudeLine({ input: 5, output: 5, cw: 0, cr: 0, sidechain: true, ts: '2026-09-01T11:00:00.000Z' }), // sidechain=真实用量
    'not json at all',
  ]
  writeFileSync(join(dir, 'proj-a', 's1.jsonl'), lines.join('\n'))
  const r = scanClaudeCode(dir)
  assert.equal(r.files, 1)
  const d1 = r.days['2026-09-01']['claude-sonnet-4-5']
  assert.equal(d1.inputTokens, 1005) // 1000 + sidechain 5
  assert.equal(d1.cacheWrite, 200)
  assert.equal(d1.cacheRead, 5000)
  assert.equal(d1.outputTokens, 305)
  assert.equal(d1.requests, 2)
  assert.equal(r.days['2026-09-02']['claude-opus-4-6'].requests, 1)
  rmSync(dir, { recursive: true, force: true })
})

const codexLine = (ts, tot, model, extra = {}) => JSON.stringify({
  timestamp: ts,
  type: 'event_msg',
  payload: { type: 'token_count', info: { total_token_usage: tot }, ...extra, ...(model ? {} : {}) },
})

test('codex: cumulative diff, cached subset, model from turn_context', () => {
  const dir = tmp()
  const lines = [
    JSON.stringify({ timestamp: '2026-09-01T08:00:00.000Z', payload: { type: 'turn_context', model: 'gpt-5-codex' } }),
    codexLine('2026-09-01T08:00:01.000Z', { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 100 }),
    codexLine('2026-09-01T08:05:00.000Z', { input_tokens: 3000, cached_input_tokens: 800, output_tokens: 500 }),
    codexLine('2026-09-02T09:00:00.000Z', { input_tokens: 3000, cached_input_tokens: 800, output_tokens: 700 }), // 跨日增量
    codexLine('2026-09-02T09:01:00.000Z', { input_tokens: 2900, cached_input_tokens: 800, output_tokens: 700 }), // 缩水:忽略
  ]
  writeFileSync(join(dir, 'rollout-x.jsonl'), lines.join('\n'))
  const r = scanCodex([dir])
  const d1 = r.days['2026-09-01']['gpt-5-codex']
  // 事件1: Δinput 1000, Δcached 400 → uncached 600;事件2: Δinput 2000, Δcached 400 → uncached 1600
  assert.equal(d1.inputTokens, 2200)
  assert.equal(d1.cacheRead, 800)
  assert.equal(d1.outputTokens, 500)
  assert.equal(d1.requests, 2)
  const d2 = r.days['2026-09-02']['gpt-5-codex']
  assert.equal(d2.outputTokens, 200)
  assert.equal(d2.requests, 1) // 缩水事件不计
  rmSync(dir, { recursive: true, force: true })
})

test('aggregate: merge + wire payload caliber (input includes cacheWrite)', () => {
  const days = mergeDays([{
    '2026-09-01': { 'm': { inputTokens: 100, cacheWrite: 20, cacheRead: 900, outputTokens: 50, requests: 2 } },
  }])
  assert.equal(dayTotal(days['2026-09-01']), 170)
  const wire = composeDaysWire(days, ['2026-09-01'])
  assert.deepEqual(wire[0].models.m, { input: 120, cacheRead: 900, output: 50, requests: 2 })
  assert.equal(wire[0].models.m.input + wire[0].models.m.output, dayTotal(days['2026-09-01']))
  assert.equal(Object.keys(wire[0].models).length, 1) // OBJECT 映射非数组
})

test('selectPendingDays: growth resend, unchanged/shrunk skip, maxYmd filter', () => {
  const days = {
    '2026-09-01': { m: { inputTokens: 10, cacheWrite: 0, cacheRead: 0, outputTokens: 10, requests: 1 } },
    '2026-09-02': { m: { inputTokens: 10, cacheWrite: 0, cacheRead: 0, outputTokens: 10, requests: 1 } },
    '2026-09-03': { m: { inputTokens: 10, cacheWrite: 0, cacheRead: 0, outputTokens: 10, requests: 1 } },
  }
  const state = { stateVersion: 1, uploadedTotals: {
    '2026-09-01': { total: 20, at: 1 },       // unchanged → skip
    '2026-09-02': { total: 40, at: 1 },       // shrunk   → skip
  } }
  const { toSend, skipped } = selectPendingDays(days, state, { maxYmd: '2026-09-03' })
  assert.deepEqual(toSend, ['2026-09-03'])
  assert.equal(skipped.length, 2)
})

test('sync: 4xx no-retry, chunking ≤30, race parse', async () => {
  const days = {}
  const dates = []
  for (let i = 1; i <= 35; i++) {
    const ymd = '2026-08-' + String(i).padStart(2, '0')
    dates.push(ymd)
    days[ymd] = { m: { inputTokens: 1, cacheWrite: 0, cacheRead: 0, outputTokens: 1, requests: 1 } }
  }
  let calls = 0
  const bodies = []
  const fetchImpl = async (url, init) => {
    calls += 1
    bodies.push(JSON.parse(init.body))
    return new Response(JSON.stringify({ ok: true, results: [], race: { participants: 2, me: { rank: 1, total: 70, topPct: 50 } } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const r = await uploadDays({ anonId: 'abcdefgh', days, dates, endpoint: 'https://x/api/usage/ingest', fetchImpl })
  assert.equal(calls, 2)                    // 35 日 → 30 + 5
  assert.equal(bodies[0].days.length, 30)
  assert.equal(bodies[0].schemaVersion, 1)
  assert.ok(r.outcomes.every((o) => o.ok))
  assert.deepEqual(r.raceMe, { rank: 1, total: 70, topPct: 50 })
  assert.equal(parseRaceMe({ me: null }), null)
  // 400 不重试
  let c400 = 0
  const f400 = async () => { c400 += 1; return new Response('{"error":"BAD_DATE"}', { status: 400 }) }
  const r2 = await uploadDays({ anonId: 'abcdefgh', days, dates: ['2026-08-01'], endpoint: 'https://x', fetchImpl: f400 })
  assert.equal(c400, 1)
  assert.equal(r2.outcomes[0].ok, false)
})

test('share: token shape, urls, text at N=1', () => {
  assert.ok(isValidShareToken('u1234567890abcdef'))
  assert.ok(!isValidShareToken('u123'))
  assert.ok(!isValidShareToken('u1234567890abcdeZ'))
  assert.equal(whoamiEndpointFrom('https://madrank.ai/api/usage/ingest'), 'https://madrank.ai/api/usage/whoami')
  assert.equal(siteOriginFrom('https://madrank.ai/api/usage/ingest'), 'https://madrank.ai')
  assert.equal(buildShareUrl('u1234567890abcdef', 'https://madrank.ai/api/usage/ingest'), 'https://madrank.ai/share/u1234567890abcdef?utm_source=node-cli&utm_campaign=usage-node')
  assert.equal(buildShareUrl(null, 'https://madrank.ai/api/usage/ingest'), 'https://madrank.ai/rank?utm_source=node-cli&utm_campaign=usage-node')
  const t = buildShareText({ total7d: 2_212_631, model: 'deepseek-chat' })
  assert.ok(t.includes('2.21M tokens'))
  assert.ok(t.includes('mostly deepseek-chat'))
  assert.ok(t.includes('Where do you rank?'))
  const t2 = buildShareText({ total7d: 5_000_000, rank: 3, participants: 40 })
  assert.ok(t2.includes('#3/40'))
})

test('identity: installation id 与插件共享路径 + 状态持久化', async () => {
  const dir = tmp()
  process.env.MADRANK_USAGE_DIR = dir
  const mod = await import('../src/identity.mjs')
  const id1 = mod.readOrCreateInstallationId()
  const id2 = mod.readOrCreateInstallationId()
  assert.equal(id1, id2)
  assert.match(id1, /^[0-9a-f-]{36}$/)
  const s = mod.emptyState()
  s.uploadedTotals['2026-09-01'] = { total: 42, at: 1 }
  s.shareToken = 'u1234567890abcdef'
  mod.saveState(s)
  const loaded = mod.loadState()
  assert.equal(loaded.uploadedTotals['2026-09-01'].total, 42)
  assert.equal(loaded.shareToken, 'u1234567890abcdef')
  delete process.env.MADRANK_USAGE_DIR
  rmSync(dir, { recursive: true, force: true })
})
