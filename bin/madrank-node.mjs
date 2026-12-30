#!/usr/bin/env node
/**
 * madrank-node — MADRank Usage Node CLI(v0.2,SPEC: MADRank_Node_v0.1_Spec.md)。
 *
 * 中立 Usage Layer:读本机各 AI CLI 的本地 usage(Claude Code / Codex /
 * Gemini CLI / OpenCode / DSH),聚合为日级 token 桶,opt-in 上传 MADRank
 * (协议 v1:只传数字,永不传内容;当天永不外发)。
 *
 * 命令:join(默认)/ scan / status / doctor / share / top5 / delete / clear-local /
 *      reset-identity / help / version
 * 旗帜:--endpoint · --yes · --dry-run · --json · --days N · --source <id>
 */
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import {
  readOrCreateInstallationId, loadState, saveState, yesterdayYmd,
  dataDir, installationIdPath, clearLocalState, resetIdentity,
} from '../src/identity.mjs'
import { top5 } from '../src/top5.mjs'
import { runSources, formatDoctorReport, totalPrimary } from '../src/doctor.mjs'
import { mergeDays, dayTotal, selectPendingDays, NODE_CLIENT_VERSION } from '../src/aggregate.mjs'
import { uploadDays, recordUploaded, DEFAULT_ENDPOINT } from '../src/sync.mjs'
import { fetchShareToken, buildShareUrl, buildShareText, fetchRaceMe } from '../src/share.mjs'

const VERSION = NODE_CLIENT_VERSION
const UTM = 'node-cli'

function parseArgs(argv) {
  const flags = { endpoint: process.env.MADRANK_ENDPOINT ?? DEFAULT_ENDPOINT, source: 'all', days: undefined, yes: false, dryRun: false, json: false, reconcile: false }
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--endpoint') flags.endpoint = argv[++i]
    else if (a === '--days') flags.days = parseInt(argv[++i], 10) || undefined
    else if (a === '--source') flags.source = argv[++i]
    else if (a === '--yes' || a === '-y') flags.yes = true
    else if (a === '--withdraw') flags.withdraw = true
    else if (a === '--dry-run') flags.dryRun = true
    else if (a === '--json') flags.json = true
    else if (a === '--reconcile') flags.reconcile = true
    else if (a === '--utm-source') flags.utmSource = argv[++i]
    else if (a === '--help' || a === '-h') positional.push('help')
    else positional.push(a)
  }
  return { flags, command: positional[0] ?? 'join' }
}

const fmt = (n) => {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
  return String(n)
}

/** 近 7 个已完成 UTC 日(滚动窗,截至 yesterday)。 */
function weekWindow(maxYmd) {
  const min = new Date(new Date(maxYmd + 'T00:00:00Z').getTime() - 6 * 86_400_000).toISOString().slice(0, 10)
  return { min, max: maxYmd }
}

function weekTotals(days, maxYmd) {
  const { min } = weekWindow(maxYmd)
  let total = 0
  let cached = 0
  const models = new Map()
  for (const [ymd, day] of Object.entries(days)) {
    if (ymd > maxYmd || ymd < min) continue
    for (const [name, b] of Object.entries(day)) {
      const p = (b.inputTokens ?? 0) + (b.cacheWrite ?? 0) + (b.outputTokens ?? 0)
      total += p
      // cacheWrite 已计入输入侧计费主口径(total);cached 仅统计 cacheRead 对齐服务端独立桶,避免双算
      cached += b.cacheRead ?? 0
      models.set(name, (models.get(name) ?? 0) + p)
    }
  }
  let topModel = null
  let top = 0
  for (const [m, v] of models) if (v > top) { top = v; topModel = m }
  return { total, cached, topModel }
}

async function confirm(question) {
  const rl = createInterface({ input: stdin, output: stdout })
  try {
    const answer = (await rl.question(question + ' ')).trim().toLowerCase()
    return answer === 'y' || answer === 'yes'
  } finally {
    rl.close()
  }
}

async function ensureShareToken(state, anonId, endpoint) {
  if (state.shareToken) return { ok: true, shareToken: state.shareToken, maskAnon: state.maskAnon }
  const r = await fetchShareToken(anonId, endpoint)
  if (r.ok) {
    state.shareToken = r.shareToken
    state.maskAnon = r.maskAnon
    state.endpoint = endpoint
    saveState(state)
  }
  return r
}

function printScanPreview(scans, maxYmd) {
  for (const s of scans) {
    const mark = s.failed ? '✗' : s.detected ? '✓' : '–'
    const extra = []
    if (s.detected && !s.failed) extra.push(fmt(totalPrimary(s.days)) + ' tokens')
    if (s.placeholderSuspect > 0) extra.push('⚠ ' + s.placeholderSuspect + ' placeholder-shaped')
    if (s.confidence !== 'exact' && s.detected && !s.failed) extra.push(s.confidence)
    if (s.status === 'experimental' && s.detected) extra.push('experimental')
    console.log('  ' + mark + ' ' + s.source + (extra.length ? ': ' + extra.join(' · ') : ''))
    for (const w of s.warnings) console.log('      ⚠ ' + w)
  }
}

async function cmdJoin(flags, { dry } = {}) {
  const anonId = readOrCreateInstallationId()
  const state = loadState()
  const scans = await runSources(flags.source)
  const days = mergeDays(scans.map((s) => s.days))
  const maxYmd = yesterdayYmd()
  const week = weekTotals(days, maxYmd)
  const allDays = Object.keys(days).filter((d) => d <= maxYmd).sort()
  const { toSend, skipped } = selectPendingDays(days, state, { maxYmd, limitDays: flags.days })

  if (flags.json) {
    const payload = {
      command: dry ? 'scan' : 'join', dryRun: flags.dryRun || dry,
      installationIdFile: installationIdPath(),
      sources: scans.map((s) => ({
        source: s.source, parserVersion: s.parserVersion, status: s.status,
        detected: s.detected, files: s.files, usageEvents: s.usageEvents,
        duplicates: s.duplicates, invalid: s.invalid, placeholderSuspect: s.placeholderSuspect,
        confidence: s.confidence, warnings: s.warnings,
      })),
      completedDays: allDays.length,
      week7d: { total: week.total, cached: week.cached, topModel: week.topModel },
      pendingDays: toSend.length, skippedDays: skipped.length,
    }
    if (!dry && !flags.dryRun) {
      if (toSend.length > 0 && !flags.yes) {
        payload.aborted = true
        payload.reason = 'confirmation-required'
        payload.uploaded = false
        process.exitCode = 2
        console.log(JSON.stringify(payload, null, 2))
        return
      }
      const up = toSend.length > 0
        ? await uploadDays({ anonId, days, dates: toSend, endpoint: flags.endpoint })
        : { outcomes: [], race: null, raceMe: null }
      if (toSend.length > 0 && up.outcomes.every((o) => o.ok)) {
        recordUploaded(state, days, toSend)
        state.endpoint = flags.endpoint
        saveState(state)
      }
      const token = await ensureShareToken(state, anonId, flags.endpoint)
      payload.uploaded = toSend.length > 0 && up.outcomes.every((o) => o.ok)
      payload.race = up.raceMe
      payload.shareUrl = buildShareUrl(token.ok ? token.shareToken : null, flags.endpoint, flags.utmSource ?? UTM)
      payload.failed = up.outcomes.filter((o) => !o.ok)
      console.log(JSON.stringify(payload, null, 2))
      return
    }
    console.log(JSON.stringify(payload, null, 2))
    return
  }

  console.log('MADRank Usage Node v' + VERSION)
  printScanPreview(scans, maxYmd)
  console.log('  identity: ' + installationIdPath() + ' (shared with DSH plugin — one machine, one node)')
  console.log('  local: ' + allDays.length + ' completed days · last-7d ' + fmt(week.total) + ' primary' +
    (week.cached > 0 ? ' · ' + fmt(week.cached) + ' cached' : '') +
    (week.topModel ? ' · mostly ' + week.topModel : ''))

  if (dry) {
    console.log('  scan-only: nothing uploaded.')
    return
  }
  if (toSend.length === 0) {
    console.log('  up to date — nothing new to upload' + (skipped.length ? ' (' + skipped.length + ' days already known)' : ''))
  } else {
    const totalNew = toSend.reduce((acc, d) => acc + dayTotal(days[d]), 0)
    console.log('  to upload: ' + toSend.length + ' days (' + toSend[0] + ' … ' + toSend[toSend.length - 1] + ', ' + fmt(totalNew) + ' tokens)')
    if (flags.dryRun) {
      console.log('  dry-run: payload composed, nothing sent.')
      return
    }
    let go = flags.yes
    if (!go) {
      if (!stdout.isTTY) {
        console.error('  non-interactive run: pass --yes to upload. aborting (nothing sent).')
        process.exitCode = 2
        return
      }
      go = await confirm('  upload daily aggregates to ' + new URL(flags.endpoint).origin + '? [y/N]')
    }
    if (!go) {
      console.log('  aborted — nothing sent.')
      return
    }
    const up = await uploadDays({ anonId, days, dates: toSend, endpoint: flags.endpoint })
    const failed = up.outcomes.filter((o) => !o.ok)
    if (failed.length === 0) {
      recordUploaded(state, days, toSend)
      state.endpoint = flags.endpoint
      saveState(state)
      console.log('  uploaded ' + toSend.length + ' days — ok')
    } else {
      console.log('  uploaded with failures: ' + failed.map((f) => f.date + '(' + f.detail + ')').join(', '))
      console.log('  state not advanced for failed days; re-run to retry.')
    }
    if (up.raceMe) {
      const me = up.raceMe
      const sole = me.rank === 1 && (up.race?.participants ?? 1) === 1
      console.log('  RACE · 7-day uncached: #' + me.rank + '/' + (up.race?.participants ?? '?') + ' · ' + fmt(me.total) + ' tokens' + (sole ? ' (only participant — invite others!)' : ' · top ' + me.topPct + '%'))
    } else {
      console.log('  rank: not ranked yet (need data inside the rolling 7-day window)')
    }
  }

  const token = await ensureShareToken(state, anonId, flags.endpoint)
  if (token.ok) {
    console.log('  share: ' + buildShareUrl(token.shareToken, flags.endpoint, flags.utmSource ?? UTM))
    console.log('         (OG social card auto-generated; link goes to the live rank)')
  } else {
    console.log('  share: unavailable (' + (token.detail ?? 'whoami failed') + ') — retry with: madrank-node share')
  }
}

async function cmdStatus(flags) {
  const scans = await runSources(flags.source)
  const maxYmd = yesterdayYmd()
  const state = loadState()
  readOrCreateInstallationId()
  if (flags.json) {
    console.log(JSON.stringify({
      maskAnon: state.maskAnon ?? null,
      sources: scans.map((s) => ({ source: s.source, detected: s.detected, parserVersion: s.parserVersion, week7d: weekTotals(s.days, maxYmd).total })),
      uploadedDays: Object.keys(state.uploadedTotals).length,
    }, null, 2))
    return
  }
  console.log('MADRank node status · data dir ' + dataDir())
  // 公开掩码 = 服务端加盐哈希尾四(whoami 换取);未同步前不显示(原始 id 尾号≠掩码,不外露)
  console.log('  identity: ' + (state.maskAnon ? state.maskAnon + '  (public mask)' : 'not synced yet') + '  · shared with DSH plugin')
  for (const s of scans) {
    const w = weekTotals(s.days, maxYmd)
    console.log('  ' + (s.detected ? '✓' : '–') + ' ' + s.source.padEnd(12) +
      (s.detected ? fmt(w.total).padStart(9) + ' /7d   ' + s.parserVersion : 'not found'))
  }
  const merged = mergeDays(scans.map((s) => s.days))
  const w = weekTotals(merged, maxYmd)
  console.log('  ────────────────────────────')
  console.log('  7-day primary: ' + fmt(w.total) + (w.topModel ? ' · mostly ' + w.topModel : ''))
  const uploaded = Object.keys(state.uploadedTotals).sort()
  console.log('  uploaded days: ' + uploaded.length + (uploaded.length ? ' (latest ' + uploaded[uploaded.length - 1] + ')' : '') + ' · joined: ' + (state.shareToken ? 'yes' : 'no'))
}

async function cmdDoctor(flags) {
  const scans = await runSources(flags.source)
  if (flags.json) {
    console.log(JSON.stringify(scans.map((s) => ({ ...s, days: undefined })), null, 2))
    return
  }
  console.log(formatDoctorReport(scans, { reconcile: flags.reconcile || true }))
}

async function cmdShare(flags) {
  const anonId = readOrCreateInstallationId()
  const state = loadState()
  const token = await ensureShareToken(state, anonId, flags.endpoint)
  if (!token.ok) {
    console.error('share unavailable: ' + (token.detail ?? 'whoami failed'))
    process.exitCode = 1
    return
  }
  const scans = await runSources(flags.source)
  const merged = mergeDays(scans.map((s) => s.days))
  const week = weekTotals(merged, yesterdayYmd())
  // 服务器权威取数:文案数字以 /api/usage/me 为准(修复缓存陈旧),离线回退本地
  const fresh = await fetchRaceMe(flags.endpoint, token.shareToken)
  const total7d = fresh?.me?.total ?? week.total
  const itemModel = fresh?.topModel ?? week.topModel
  const url = buildShareUrl(token.shareToken, flags.endpoint, flags.utmSource ?? UTM)
  console.log(url)
  console.log('')
  console.log(String.fromCharCode(34) + buildShareText({ total7d, rank: fresh?.me?.rank, participants: fresh?.participants, model: itemModel }) + String.fromCharCode(34))
}

async function cmdDelete(flags) {
  const anonId = readOrCreateInstallationId()
  const state = loadState()
  const endpoint = flags.endpoint.replace(/\/api\/usage\/ingest\/?$/, '/api/usage/delete')
  let go = flags.yes
  if (!go) {
    if (!stdout.isTTY) {
      console.error('non-interactive run: pass --yes to delete. aborting.')
      process.exitCode = 2
      return
    }
    go = await confirm('  delete ALL your anonymous daily rows on MADRank? [y/N]')
  }
  if (!go) {
    console.log('aborted.')
    return
  }
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ anonId }),
    })
    if (!res.ok) {
      console.error('delete failed: http ' + res.status)
      process.exitCode = 1
      return
    }
    state.uploadedTotals = {}
    delete state.shareToken
    delete state.maskAnon
    saveState(state)
    console.log('deleted. (local logs untouched — only MADRank rows removed; idempotent)')
  } catch (err) {
    console.error('delete failed: ' + (err instanceof Error ? err.message : String(err)))
    process.exitCode = 1
  }
}

async function cmdClearLocal(flags) {
  let go = flags.yes
  if (!go) {
    if (!stdout.isTTY) {
      console.error('non-interactive run: pass --yes. aborting.')
      process.exitCode = 2
      return
    }
    go = await confirm('  clear local node state (uploaded marks + share token)? source CLI data untouched. [y/N]')
  }
  if (!go) {
    console.log('aborted.')
    return
  }
  const removed = clearLocalState()
  console.log(removed.length ? 'removed: ' + removed.join(', ') : 'nothing to clear (already clean)')
}

async function cmdResetIdentity(flags) {
  let go = flags.yes
  if (!go) {
    if (!stdout.isTTY) {
      console.error('non-interactive run: pass --yes. aborting.')
      process.exitCode = 2
      return
    }
    go = await confirm('  reset installation identity? This creates a NEW participant (old node freezes). Shared with the DSH plugin. [y/N]')
  }
  if (!go) {
    console.log('aborted.')
    return
  }
  const removed = resetIdentity()
  console.log(removed
    ? 'identity removed — next run generates a fresh anonymous participant.'
    : 'no existing identity found — next run generates one anyway.')
}

function help() {
  console.log(`MADRank Usage Node v${VERSION} — the neutral usage layer for AI clients

USAGE
  npx @qomob/madrank-node join          scan + upload completed days (default)
  madrank-node scan                     local scan only, no upload
  madrank-node status                   per-source 7-day totals + identity
  madrank-node doctor [--reconcile]     source health & parser trust report
  madrank-node share                    your share link (OG social card)
  madrank-node top5                     private link for your 7-day rank and product
  madrank-node top5 --withdraw          withdraw even when submissions are paused
  madrank-node delete                   delete your anonymous rows on MADRank
  madrank-node clear-local              clear local node state only
  madrank-node reset-identity           new anonymous participant identity

SOURCES
  claude-code (verified) · codex (verified) · opencode (verified)
  gemini-cli (experimental) · dsh plugin store (verified)

FLAGS
  --source <id>      one source or all (default all)
  --endpoint URL     ingest endpoint (default https://madrank.ai/api/usage/ingest)
  --days N · --dry-run · --yes · --json · --reconcile

PRIVACY
  Shares daily token counts + model names + a salted anonymous id. Nothing else.
  Never prompts, responses, files, tool calls, or keys. Today is never uploaded.`)
}

const { flags, command } = parseArgs(process.argv.slice(2))
switch (command) {
  case 'join': await cmdJoin(flags); break
  case 'scan': await cmdJoin(flags, { dry: true }); break
  case 'status': await cmdStatus(flags); break
  case 'doctor': await cmdDoctor(flags); break
  case 'top5':
    try {
      await top5(flags, confirm)
    } catch (error) {
      console.error('Top 5: ' + error.message)
      process.exitCode = 1
    }
    break
  case 'share': await cmdShare(flags); break
  case 'delete': await cmdDelete(flags); break
  case 'clear-local': await cmdClearLocal(flags); break
  case 'reset-identity': await cmdResetIdentity(flags); break
  case 'version': case '--version': case '-v': console.log(VERSION); break
  default: help(); process.exitCode = command === 'help' ? 0 : (command ? 1 : 0)
}
