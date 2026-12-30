import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { dayTotal, composeDaysWire, selectPendingDays, NODE_CLIENT_VERSION } from '../src/aggregate.mjs'
import { recordUploaded } from '../src/sync.mjs'

const CLI = join(import.meta.dirname, '..', 'bin', 'madrank-node.mjs')

function makeFixture() {
  const work = mkdtempSync(join(tmpdir(), 'madrank-cli-reg-'))
  const claudeDir = join(work, 'claude')
  const projDir = join(claudeDir, 'proj-a')
  mkdirSync(projDir, { recursive: true })
  const y1 = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
  const line = JSON.stringify({
    type: 'assistant',
    uuid: 'u-1',
    timestamp: `${y1}T10:00:00.000Z`,
    message: {
      model: 'claude-sonnet-4-5',
      content: [{ type: 'text', text: 'ok' }],
      usage: {
        input_tokens: 100,
        cache_creation_input_tokens: 50,
        cache_read_input_tokens: 300,
        output_tokens: 20,
      },
    },
  })
  writeFileSync(join(projDir, 's1.jsonl'), line + '\n')
  return {
    work,
    y1,
    env: { ...process.env, MADRANK_USAGE_DIR: work, MADRANK_CLAUDE_DIR: claudeDir },
    cleanup: () => rmSync(work, { recursive: true, force: true }),
  }
}

function runCli(args, env) {
  return new Promise((resolve) => {
    const child = spawn('node', [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve({ status: null, stdout: out, stderr: err, timedOut: true })
    }, 15_000)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ status: code, stdout: out, stderr: err, timedOut: false })
    })
  })
}

async function withServer(handler, fn) {
  const srv = createServer(handler)
  await new Promise((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', resolve)
  })
  try {
    await fn(srv.address().port)
  } finally {
    srv.closeAllConnections?.()
    await new Promise((r) => srv.close(r))
  }
}

test('CLI regression: join --json without --yes exits 2 and sends zero HTTP requests', async () => {
  const fx = makeFixture()
  const requests = []
  try {
    await withServer((req, res) => {
      requests.push({ method: req.method, url: req.url })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    }, async (port) => {
      const r = await runCli(
        ['join', '--json', '--source', 'claude-code', '--endpoint', `http://127.0.0.1:${port}/api/usage/ingest`],
        fx.env,
      )
      assert.equal(r.timedOut, false)
      assert.equal(r.status, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`)
      const parsed = JSON.parse(r.stdout)
      assert.equal(parsed.aborted, true)
      assert.equal(parsed.reason, 'confirmation-required')
      assert.equal(parsed.uploaded, false)
    })
    assert.equal(requests.length, 0)
  } finally {
    fx.cleanup()
  }
})

test('CLI regression: join --json --dry-run exits 0 and sends zero HTTP requests', async () => {
  const fx = makeFixture()
  const requests = []
  try {
    await withServer((req, res) => {
      requests.push({ method: req.method, url: req.url })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    }, async (port) => {
      const r = await runCli(
        ['join', '--json', '--dry-run', '--source', 'claude-code', '--endpoint', `http://127.0.0.1:${port}/api/usage/ingest`],
        fx.env,
      )
      assert.equal(r.timedOut, false)
      assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`)
      const parsed = JSON.parse(r.stdout)
      assert.equal(parsed.dryRun, true)
      assert.equal(parsed.pendingDays, 1)
    })
    assert.equal(requests.length, 0)
  } finally {
    fx.cleanup()
  }
})

test('aggregate regression: dayTotal, selectPendingDays, recordUploaded match wire uncached total with cacheWrite', () => {
  const day = '2026-09-01'
  const baseDays = {
    [day]: { m: { inputTokens: 100, cacheWrite: 50, cacheRead: 300, outputTokens: 20, requests: 1 } },
  }
  const wire = composeDaysWire(baseDays, [day])
  const serverUncached = wire[0].models.m.input + wire[0].models.m.output
  assert.equal(serverUncached, 170)
  assert.equal(dayTotal(baseDays[day]), 170)

  const state = { stateVersion: 1, uploadedTotals: {} }
  recordUploaded(state, baseDays, [day])
  assert.equal(state.uploadedTotals[day].total, 170)

  // Unchanged day is skipped
  const unchanged = selectPendingDays(baseDays, state, { maxYmd: day })
  assert.deepEqual(unchanged.toSend, [])
  assert.equal(unchanged.skipped.length, 1)

  // Growing cacheWrite alone must trigger re-upload
  const grownDays = {
    [day]: { m: { inputTokens: 100, cacheWrite: 80, cacheRead: 300, outputTokens: 20, requests: 2 } },
  }
  assert.equal(dayTotal(grownDays[day]), 200)
  const grown = selectPendingDays(grownDays, state, { maxYmd: day })
  assert.deepEqual(grown.toSend, [day])
  assert.equal(grown.skipped.length, 0)
})

test('CLI regression: scan --json week7d.total includes cacheWrite and week7d.cached is finite cacheRead', async () => {
  const fx = makeFixture()
  try {
    const r = await runCli(['scan', '--json', '--source', 'claude-code'], fx.env)
    assert.equal(r.timedOut, false)
    assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`)
    const parsed = JSON.parse(r.stdout)
    assert.equal(parsed.week7d.total, 170)
    assert.equal(typeof parsed.week7d.cached, 'number')
    assert.ok(Number.isFinite(parsed.week7d.cached))
    assert.equal(parsed.week7d.cached, 300)
  } finally {
    fx.cleanup()
  }
})

test('CLI regression: status --json omits identitySuffix and raw installation ID suffix', async () => {
  const fx = makeFixture()
  try {
    const r = await runCli(['status', '--json', '--source', 'claude-code'], fx.env)
    assert.equal(r.timedOut, false)
    assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`)
    const id = readFileSync(join(fx.work, 'installation-id'), 'utf8').trim()
    const rawSuffix = id.slice(-4)
    const parsed = JSON.parse(r.stdout)
    assert.equal('identitySuffix' in parsed, false)
    assert.equal(parsed.maskAnon, null)
    assert.equal(parsed.sources[0].week7d, 170)
    assert.ok(!r.stdout.includes(id), 'stdout must not leak full installation id')
    assert.ok(!r.stdout.includes(rawSuffix), 'stdout must not leak raw installation id suffix')
  } finally {
    fx.cleanup()
  }
})

test('top5 requires consent and exchanges only the existing installation ID for a private fragment', async () => {
  const fx = makeFixture()
  const seen = []
  const token = 'mc_' + 'A'.repeat(43)
  writeFileSync(join(fx.work, 'installation-id'), 'synthetic-identity')
  try {
    await withServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      seen.push([req.method, req.url, JSON.parse(body)])
      res.end(JSON.stringify({ ok: true, purpose: 'manage', claimToken: token }))
    }, async (port) => {
      const origin = 'http://127.0.0.1:' + port
      const args = ['top5', '--json', '--endpoint', origin + '/api/usage/ingest']
      assert.equal((await runCli(args, fx.env)).status, 2)
      assert.equal((await runCli([...args, '--dry-run', '--yes'], fx.env)).status, 0)
      assert.equal(seen.length, 0)
      const result = await runCli([...args, '--yes'], fx.env)
      assert.equal(result.status, 0)
      assert.deepEqual(seen, [['POST', '/api/top5/claim/start', { anonId: 'synthetic-identity', purpose: 'manage' }]])
      assert.deepEqual(JSON.parse(result.stdout), { manageUrl: origin + '/top5#token=' + token })
      assert.equal(result.stderr.includes(token), false)
      assert.throws(() => readFileSync(join(fx.work, 'node-state.json')), { code: 'ENOENT' })
    })
  } finally {
    fx.cleanup()
  }
})

test('top5 --withdraw requests a withdrawal claim only and never prints its token', async () => {
  const fx = makeFixture()
  const seen = []
  const token = 'mc_' + 'B'.repeat(43)
  writeFileSync(join(fx.work, 'installation-id'), 'synthetic-identity')
  try {
    await withServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      seen.push([req.url, req.headers.authorization, body && JSON.parse(body).purpose])
      res.end(JSON.stringify({ ok: true, purpose: 'withdraw', claimToken: token }))
    }, async (port) => {
      const result = await runCli(['top5', '--withdraw', '--yes', '--endpoint', 'http://127.0.0.1:' + port], fx.env)
      assert.equal(result.status, 0)
      assert.deepEqual(seen, [
        ['/api/top5/claim/start', undefined, 'withdraw'],
        ['/api/top5/product/withdraw', 'Bearer ' + token, ''],
      ])
      assert.equal((result.stdout + result.stderr).includes(token), false)
    })
  } finally {
    fx.cleanup()
  }
})

test('version regression: package.json, NODE_CLIENT_VERSION, and CLI --version stay in sync', async () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'))
  assert.equal(NODE_CLIENT_VERSION, pkg.version)
  assert.equal(pkg.version, '0.3.0')
  const r = await runCli(['--version'], process.env)
  assert.equal(r.timedOut, false)
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`)
  assert.equal(r.stdout.trim(), pkg.version)
})
