import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { resolveSourceId } from '../src/doctor.mjs'

const sourceArtifact = join(import.meta.dirname, '..', 'skills', 'madrank-sync', 'scripts', 'collect.mjs')
let ARTIFACT, SHA

const claudeLine = (id, ts, inTok, out, cr, cw, model) => JSON.stringify({
  type: 'assistant', uuid: id, timestamp: ts,
  message: { model, content: [{ type: 'text', text: 'ok' }],
    usage: { input_tokens: inTok, cache_creation_input_tokens: cw, cache_read_input_tokens: cr, output_tokens: out } },
})
function fixtureDays() {
  const now = Date.now()
  const y1 = new Date(now - 2 * 86400000).toISOString().slice(0, 10)
  const y2 = new Date(now - 1 * 86400000).toISOString().slice(0, 10)
  const today = new Date(now).toISOString().slice(0, 10)
  return { y1, y2, today, lines: [
    claudeLine('a1', y1 + 'T10:00:00.000Z', 1000, 200, 3000, 50, 'claude-sonnet-4-5'),
    claudeLine('a2', y1 + 'T11:00:00.000Z', 2000, 400, 6000, 100, 'claude-sonnet-4-5'),
    claudeLine('a3', y2 + 'T09:00:00.000Z', 500, 100, 1500, 25, 'claude-opus-4-6'),
    claudeLine('a4', today + 'T09:00:00.000Z', 9999, 999, 0, 0, 'claude-sonnet-4-5'),
  ] }
}

let env, work
before(() => {
  work = mkdtempSync(join(tmpdir(), 'madrank-skill-'))
  ARTIFACT = join(work, 'collect.mjs')
  SHA = ARTIFACT + '.sha256'
  writeFileSync(ARTIFACT, readFileSync(sourceArtifact))
  writeFileSync(SHA, readFileSync(sourceArtifact + '.sha256'))
  env = { ...process.env, MADRANK_USAGE_DIR: work, MADRANK_CLAUDE_DIR: join(work, 'claude') }
})
after(() => { try { rmSync(work, { recursive: true, force: true }) } catch { /* ignore */ } })

/** 异步 spawn:测试进程内还有同进程 HTTP 服务器,阻塞式 spawnSync 会饿死它。 */
function runCollect(args, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn('node', [ARTIFACT, ...args], { env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ status: null, stdout: out, stderr: err, timedOut: true }) }, 15000)
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, stdout: out, stderr: err, timedOut: false }) })
  })
}

async function withServer(handler, fn) {
  const srv = createServer(handler)
  await new Promise((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', resolve)
  })
  srv.keepAliveTimeout = 100
  srv.unref?.()
  try {
    await fn(srv.address().port)
  } finally {
    srv.closeAllConnections?.()
    await new Promise((r) => srv.close(r))
  }
}

/** 仅记录 ingest 命中(过滤 waitServer 的 _ping)。 */
function ingestOnlyHits(hits, req) {
  if (req.url && req.url.includes('/api/usage/ingest')) hits.push(req.url)
}

async function waitServer(port) {
  for (let i = 0; i < 60; i++) {
    try { await fetch('http://127.0.0.1:' + port + '/_ping', { method: 'GET' }); return } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100))
  }
}

test('别名:claude→claude-code,gemini→gemini-cli', () => {
  assert.equal(resolveSourceId('claude'), 'claude-code')
  assert.equal(resolveSourceId('gemini'), 'gemini-cli')
  assert.equal(resolveSourceId('opencode'), 'opencode')
})

test('skill: dry-run 摘要含完整性行,不上传', async () => {
  mkdirSync(env.MADRANK_CLAUDE_DIR, { recursive: true })
  writeFileSync(join(env.MADRANK_CLAUDE_DIR, 's.jsonl'), fixtureDays().lines.join('\n'))
  const r = await runCollect(['--dry-run', '--channel=test', '--source=claude-code'])
  assert.equal(r.status, 0, 'status ' + r.status + ' timedOut ' + r.timedOut + ' out ' + r.stdout)
  assert.ok(r.stdout.includes('claude-code: 4 records'), r.stdout) // 今天那行也计入记录数
  assert.ok(r.stdout.includes('completed days: 2'), r.stdout)
  assert.ok(r.stdout.includes('integrity: pinned hash OK'), r.stdout)
})

test('skill: --sync 无 --yes 拒绝(exit 2),服务器未收到请求', async () => {
  const hits = []
  await withServer((req, res) => { ingestOnlyHits(hits, req); res.end('{}') }, async (port) => {
    await waitServer(port)
    const r = await runCollect(['--sync', '--channel=test', '--source=claude-code', '--endpoint=http://127.0.0.1:' + port + '/api/usage/ingest'])
    assert.equal(r.status, 2, 'status ' + r.status + ' timedOut ' + r.timedOut + ' out ' + r.stdout)
  })
  assert.equal(hits.length, 0)
})

test('skill: --sync + --yes 上传,payload 与脚本聚合严格相等、skill: 渠道、当天不在', async () => {
  const { y1, y2, today } = fixtureDays()
  let received = null
  await withServer((req, res) => {
    if (!(req.url || '').includes('/api/usage/ingest') || req.method !== 'POST') { res.end('{}'); return }
    let b = ''
    req.on('data', (d) => { b += d })
    req.on('end', () => {
      received = JSON.parse(b || '{}')
      res.end(JSON.stringify({ ok: true, results: [], race: { participants: 2, me: { rank: 1, total: 4700, topPct: 50 } } }))
    })
  }, async (port) => {
    await waitServer(port)
    const r = await runCollect(['--sync', '--yes', '--channel=test', '--source=claude-code',
      '--endpoint=http://127.0.0.1:' + port + '/api/usage/ingest'])
    assert.equal(r.status, 0, 'status ' + r.status + ' timedOut ' + r.timedOut + '\n---stdout---\n' + r.stdout)
  })
  assert.ok(received, 'server must receive a payload')
  assert.equal(received.schemaVersion, 1)
  assert.ok(received.sourceClientVersion.startsWith('skill:test@'), received.sourceClientVersion)
  const d1 = received.days.find((d) => d.date === y1)
  const d2 = received.days.find((d) => d.date === y2)
  assert.ok(d1 && d2)
  assert.deepEqual(d1.models['claude-sonnet-4-5'], { input: 3150, cacheRead: 9000, output: 600, requests: 2 })
  assert.deepEqual(d2.models['claude-opus-4-6'], { input: 525, cacheRead: 1500, output: 100, requests: 1 })
  assert.ok(!received.days.some((d) => d.date === today))
})

test('skill: sha256 钉签被篡改 → --sync 拒绝(exit 3),服务器未收到请求', async () => {
  const orig = readFileSync(SHA, 'utf8')
  const hits = []
  try {
    writeFileSync(SHA, '0'.repeat(64) + '  collect.mjs\n')
    await withServer((req, res) => { ingestOnlyHits(hits, req); res.end('{}') }, async (port) => {
      await waitServer(port)
      const r = await runCollect(['--sync', '--yes', '--source=claude-code', '--endpoint=http://127.0.0.1:' + port + '/api/usage/ingest'])
      assert.equal(r.status, 3, 'status ' + r.status + ' timedOut ' + r.timedOut + ' out ' + r.stdout)
      assert.ok(r.stderr.includes('REFUSED'), r.stderr)
    })
  } finally {
    writeFileSync(SHA, orig)
  }
  assert.equal(hits.length, 0)
})
