/**
 * skill-entry.mjs — MADRank Sync skill 入口(打包产物 skills/madrank-sync/scripts/collect.mjs)。
 *
 * 能力形态:AI agent 技能(Claude Code / DSH / Codex)调用。
 * 禁虚报红线(与 SKILL.md 硬规则成对):
 *   1. 本脚本是"扫描→聚合→校验→上传"的唯一计算者;agent 只转发输出与确认。
 *   2. 自篡改校验:打包产物旁置 <file>.sha256,上传前校验自身哈希,
 *      不符 → 拒绝 --sync(防替换脚本虚报)。
 *   3. 无 --yes 不上传;当天永不外发;幂等/单调复用服务端契约。
 * 渠道可观测:sourceClientVersion = skill:<channel>@<version>(服务端原样记录)。
 */

import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, basename } from 'node:path'
import { readOrCreateInstallationId, loadState, saveState, yesterdayYmd } from './identity.mjs'
import { runSources } from './doctor.mjs'
import { mergeDays, dayTotal, selectPendingDays, NODE_CLIENT_VERSION } from './aggregate.mjs'
import { uploadDays, recordUploaded, DEFAULT_ENDPOINT } from './sync.mjs'
import { fetchShareToken, buildShareUrl } from './share.mjs'

const VERSION = NODE_CLIENT_VERSION
const SELF = fileURLToPath(import.meta.url)
const SHA_FILE = join(dirname(SELF), basename(SELF) + '.sha256')

const fmt = (n) => {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
  return String(n)
}

function selfIntegrityOk() {
  try {
    if (!existsSync(SHA_FILE)) return false
    const pinned = readFileSync(SHA_FILE, 'utf8').trim().split(/\s+/)[0]
    const mine = createHash('sha256').update(readFileSync(SELF)).digest('hex')
    return mine === pinned
  } catch {
    return false
  }
}

function parseArgs(argv) {
  const flags = { mode: 'dry', channel: 'claude-code', yes: false, source: 'all', endpoint: process.env.MADRANK_ENDPOINT ?? DEFAULT_ENDPOINT }
  for (const a of argv) {
    if (a === '--sync') flags.mode = 'sync'
    if (a === '--dry-run') flags.mode = 'dry'
    if (a === '--yes') flags.yes = true
    if (a.startsWith('--channel=')) flags.channel = a.slice('--channel='.length)
    if (a.startsWith('--source=')) flags.source = a.slice('--source='.length)
    if (a.startsWith('--endpoint=')) flags.endpoint = a.slice('--endpoint='.length)
  }
  return flags
}

async function run() {
  const flags = parseArgs(process.argv.slice(2))
  const channel = /^[a-z0-9-]{1,24}$/.test(flags.channel) ? flags.channel : 'claude-code'
  const clientVersion = 'skill:' + channel + '@' + VERSION

  const anonId = readOrCreateInstallationId()
  const state = loadState()
  const scans = await runSources(flags.source)
  const days = mergeDays(scans.map((s) => s.days))
  const maxYmd = yesterdayYmd()
  const allDays = Object.keys(days).filter((d) => d <= maxYmd).sort()
  let total7d = 0
  for (const d of allDays.slice(-7)) total7d += dayTotal(days[d])

  // ── 摘要(只给数字与信任标记;绝不含任何内容) ──
  const lines = ['MADRank sync · skill channel ' + clientVersion]
  let unhealthy = 0
  for (const s of scans) {
    const mark = s.failed ? '✗' : s.detected ? '✓' : '–'
    const bits = []
    if (s.detected && !s.failed) {
      bits.push(s.usageEvents + ' records')
      bits.push(fmt(totalPrimaryOf(s.days)) + ' all-time')
      if (s.placeholderSuspect > 0) bits.push('⚠ ' + s.placeholderSuspect + ' placeholder-shaped')
      if (s.invalid > 0) bits.push('⚠ ' + s.invalid + ' invalid lines')
      if (s.confidence !== 'exact') bits.push(s.confidence)
    } else {
      unhealthy += 1
    }
    lines.push('  ' + mark + ' ' + s.source + (bits.length ? ': ' + bits.join(' · ') : ''))
  }
  lines.push('  completed days: ' + allDays.length + ' · last-7d primary: ' + fmt(total7d))
  lines.push('  will upload only completed UTC days; today never.')

  if (flags.mode === 'dry') {
    console.log(lines.join('\n'))
    console.log(selfIntegrityOk() ? '  integrity: pinned hash OK' : '  integrity: NOT VERIFIED (abort sync until rehash)')
    return 0
  }

  // ── 上传路径 ──
  if (!selfIntegrityOk()) {
    console.error('REFUSED: collect.mjs hash does not match its pinned sha256 — do not run --sync until the package is re-verified.')
    return 3
  }
  const { toSend, skipped } = selectPendingDays(days, state, { maxYmd })
  lines.push('  to upload: ' + toSend.length + ' days' + (skipped.length ? ' (' + skipped.length + ' already known)' : ''))
  console.log(lines.join('\n'))
  if (!flags.yes) {
    console.error('REFUSED: --sync requires explicit user confirmation (--yes). Ask the user first; never decide on your own.')
    return 2
  }
  if (toSend.length === 0) {
    console.log('  up to date — nothing to upload.')
    return 0
  }
  const up = await uploadDays({ anonId, days, dates: toSend, endpoint: flags.endpoint, clientVersion })
  const failed = up.outcomes.filter((o) => !o.ok)
  if (failed.length > 0) {
    console.error('  upload failed: ' + failed.map((f) => f.date + '(' + f.detail + ')').join(', '))
    return 1
  }
  recordUploaded(state, days, toSend)
  state.endpoint = flags.endpoint
  saveState(state)
  if (up.raceMe) {
    console.log('  RACE: #' + up.raceMe.rank + '/' + (up.race?.participants ?? '?') + ' · ' + fmt(up.raceMe.total) + ' tokens · top ' + up.raceMe.topPct + '%')
  }
  const token = await fetchShareToken(anonId, flags.endpoint)
  if (token.ok) {
    console.log('  share: ' + buildShareUrl(token.shareToken, flags.endpoint, 'skill-' + channel))
  }
  return 0
}

function totalPrimaryOf(days) {
  let t = 0
  for (const d of Object.values(days)) t += dayTotal(d)
  return t
}

run().then((code) => { process.exitCode = code }).catch((err) => {
  console.error('collect failed: ' + (err instanceof Error ? err.message : String(err)))
  process.exitCode = 1
})
