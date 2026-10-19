import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanClaudeCode } from '../src/sources/claude-code.mjs'
import { scanGeminiCli } from '../src/sources/gemini-cli.mjs'
import { scanOpencode } from '../src/sources/opencode.mjs'
import { scanDshStore } from '../src/sources/dsh-store.mjs'
import { canonicalModel, mergeDays, dayTotal } from '../src/aggregate.mjs'
import { isClaudePlaceholder, sourceConfidence } from '../src/trust.mjs'
import { runSources, formatDoctorReport } from '../src/doctor.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'madrank-v02-'))

// ── Claude placeholder(SPEC §46 / GH#25941 防护) ──────────────────
const claudeLine = (over = {}) => JSON.stringify({
  type: 'assistant',
  uuid: over.uuid ?? crypto.randomUUID(),
  timestamp: over.ts ?? '2026-09-01T10:00:00.000Z',
  message: {
    model: over.model ?? 'claude-sonnet-4-5',
    content: over.content ?? [{ type: 'text', text: 'ok' }],
    usage: {
      input_tokens: over.input ?? 1000,
      cache_creation_input_tokens: over.cw ?? 0,
      cache_read_input_tokens: over.cr ?? 0,
      output_tokens: over.output ?? 100,
    },
  },
})

test('claude: placeholder 检测——计数保留、置信降级、doctor 可见', () => {
  const dir = tmp()
  mkdirSync(join(dir, 'p'), { recursive: true })
  const longText = 'x'.repeat(400)
  writeFileSync(join(dir, 'p', 'a.jsonl'), [
    claudeLine({ output: 1, content: [{ type: 'text', text: longText }] }), // placeholder 形状
    claudeLine({ output: 1, content: [{ type: 'text', text: 'hi' }] }),     // 短内容 output=1:不算
    claudeLine({ output: 200 }),                                            // 正常
  ].join('\n'))
  const r = scanClaudeCode(dir)
  assert.equal(r.placeholderSuspect, 1)
  assert.equal(r.usageEvents, 3)           // 数值保留(SPEC 附录 A-7)
  assert.equal(r.confidence, 'derived')    // 1/3 ≈ 33% > 1% 阈值 → 降级
  assert.ok(r.warnings.some((w) => w.includes('placeholder')))
  rmSync(dir, { recursive: true, force: true })
})

test('trust: placeholder 判据与置信度公式', () => {
  assert.equal(isClaudePlaceholder({ output_tokens: 1 }, 500), true)
  assert.equal(isClaudePlaceholder({ output_tokens: 1 }, 50), false)
  assert.equal(isClaudePlaceholder({ output_tokens: 50 }, 500), false)
  assert.equal(sourceConfidence(100, 0), 'exact')
  assert.equal(sourceConfidence(100, 2), 'derived') // 2% > 1%
  assert.equal(sourceConfidence(1000, 5), 'exact')  // 0.5% 不降级
})

// ── Gemini(usageMetadata 形状,experimental) ─────────────────────
test('gemini: prompt-cached 口径 + thoughts 归输出 + 嵌套 model', () => {
  const dir = tmp()
  const hash = join(dir, 'abc123')
  mkdirSync(join(hash, 'chats'), { recursive: true })
  writeFileSync(join(hash, 'chats', '2026-09-01-session.json'), JSON.stringify({
    model: 'gemini-2.5-pro',
    turns: [
      { role: 'user', text: 'hi' },
      { role: 'model', usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 400, candidatesTokenCount: 80, thoughtsTokenCount: 20 } },
      { role: 'model', usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 } }, // 全零行
    ],
  }))
  const r = scanGeminiCli(dir)
  assert.equal(r.detected, true)
  assert.equal(r.status, 'experimental')
  assert.equal(r.zeroRows, 1)
  const b = r.days['2026-09-01']['gemini-2.5-pro']
  assert.equal(b.inputTokens, 600)   // 1000-400
  assert.equal(b.cacheRead, 400)
  assert.equal(b.outputTokens, 100)  // 80+20
  assert.equal(b.requests, 1)
  rmSync(dir, { recursive: true, force: true })
})

// ── OpenCode(SQLite 后端;node:sqlite 不可用则跳过) ─────────────
test('opencode: disjoint 口径 + 零行剔除 + provider 前缀归一', async () => {
  let DatabaseSync
  try {
    ({ DatabaseSync } = await import('node:sqlite'))
  } catch {
    return // Node <22.5:适配器自身也是优雅降级,此处跳过
  }
  const dir = tmp()
  const dbPath = join(dir, 'opencode.db')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)')
  const ins = db.prepare('INSERT INTO message VALUES (?,?,?,?,?)')
  const row = (t, data) => ins.run('m' + t, 's1', t, t, JSON.stringify(data))
  row(1775561990073, { role: 'assistant', modelID: 'qwen3.6-plus-free', providerID: 'opencode',
    tokens: { total: 87060, input: 86720, output: 302, reasoning: 38, cache: { read: 120, write: 30 } } })
  row(1775562075176, { role: 'assistant', modelID: 'qwen3.6-plus-free', providerID: 'opencode',
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }) // 零行
  row(1775562067382, { role: 'assistant', modelID: 'qwen3.6-plus-free', providerID: 'opencode',
    tokens: { total: 95548, input: 95507, output: 41, reasoning: 0, cache: { read: 0, write: 0 } } })
  db.close()

  const r = await scanOpencode(dbPath)
  assert.equal(r.detected, true)
  assert.equal(r.confidence, 'exact')
  assert.equal(r.zeroRows, 1)
  assert.equal(r.usageEvents, 2)
  const day = Object.keys(r.days)[0]
  const b = r.days[day]['qwen3.6-plus-free']
  assert.equal(b.inputTokens, 86720 + 95507)
  assert.equal(b.outputTokens, 302 + 38 + 41) // reasoning 归输出
  assert.equal(b.cacheRead, 120)
  assert.equal(b.cacheWrite, 30)
  assert.equal(b.requests, 2)
  rmSync(dir, { recursive: true, force: true })
})

// ── DSH store(插件聚合投影直读) ──────────────────────────────────
test('dsh: usage-store.json 聚合直读 + 跨 session 合并', () => {
  const dir = tmp()
  const store = {
    stateVersion: 2,
    sessions: {
      s1: { seq: 1, days: { '2026-09-01': { models: { 'deepseek-chat': { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheWriteTokens: 10, requests: 3 } } } } },
      s2: { seq: 2, days: { '2026-09-01': { models: { 'deepseek-chat': { inputTokens: 200, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 1 } } } } },
    },
    uploadedDays: {},
  }
  const file = join(dir, 'usage-store.json')
  writeFileSync(file, JSON.stringify(store))
  const r = scanDshStore(file)
  assert.equal(r.detected, true)
  assert.equal(r.confidence, 'exact')
  assert.equal(r.parserVersion, 'dsh@1')
  const b = r.days['2026-09-01']['deepseek-chat']
  assert.equal(b.inputTokens, 300)
  assert.equal(b.requests, 4)
  // 缺文件:诚实空态
  const miss = scanDshStore(join(dir, 'nope.json'))
  assert.equal(miss.detected, false)
  assert.ok(miss.warnings.length > 0)
  rmSync(dir, { recursive: true, force: true })
})

// ── 归一与午夜边界(SPEC §12 / §14) ──────────────────────────────
test('canonicalModel: 剥 provider 前缀', () => {
  assert.equal(canonicalModel('anthropic/claude-opus-4-6'), 'claude-opus-4-6')
  assert.equal(canonicalModel('claude-opus-4-6'), 'claude-opus-4-6')
  assert.equal(canonicalModel('openai/gpt-5-codex'), 'gpt-5-codex')
  assert.equal(canonicalModel(''), 'unknown')
})

test('午夜边界:23:59:59.999Z 与 00:00:00.000Z 分属两日(UTC day rule)', () => {
  const dir = tmp()
  mkdirSync(join(dir, 'p'), { recursive: true })
  writeFileSync(join(dir, 'p', 'm.jsonl'), [
    claudeLine({ ts: '2026-09-01T23:59:59.999Z' }),
    claudeLine({ ts: '2026-09-02T00:00:00.000Z' }),
  ].join('\n'))
  const r = scanClaudeCode(dir)
  assert.ok(r.days['2026-09-01'])
  assert.ok(r.days['2026-09-02'])
  rmSync(dir, { recursive: true, force: true })
})

// ── 错误隔离与 doctor(SPEC §28-29 / §33) ────────────────────────
test('runSources: 坏目录不抛错;doctor 报告含汇总行', async () => {
  const scans = await runSources('all')
  assert.equal(scans.length, 5)
  for (const s of scans) {
    assert.equal(typeof s.detected, 'boolean')
    assert.ok(Array.isArray(s.warnings))
    assert.ok(s.parserVersion.includes('@'))
  }
  const report = formatDoctorReport(scans, { reconcile: true })
  assert.ok(report.includes('MADRank Node Doctor'))
  assert.ok(report.includes('Healthy:'))
  assert.ok(report.includes('reconcile:'))
})

test('mergeDays: 五源同名模型跨源合并后 primary 口径不变', () => {
  const merged = mergeDays([
    { '2026-09-01': { 'gpt-5-codex': { inputTokens: 100, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 10, requests: 1 } } },
    { '2026-09-01': { 'gpt-5-codex': { inputTokens: 200, outputTokens: 60, cacheReadTokens: 5, cacheWriteTokens: 0, requests: 2 } } },
  ])
  assert.equal(dayTotal(merged['2026-09-01']), 100 + 40 + 200 + 60)
  assert.equal(merged['2026-09-01']['gpt-5-codex'].requests, 3)
})
