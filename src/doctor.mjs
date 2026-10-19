/**
 * doctor.mjs — 源编排 + 健康报告(SPEC §4 doctor / §33 reconcile)。
 *
 * Parser 的可信度必须可观察,而不是藏在代码里:
 * 每源输出 detected / files / events / duplicates / invalid / placeholder /
 * zeroRows / confidence / parserVersion / warnings,末尾 Healthy/Warnings/Errors 汇总。
 * 错误隔离(SPEC §28):单源抛错 → 记录该源 failed,其余源继续。
 */

import { scanClaudeCode } from './sources/claude-code.mjs'
import { scanCodex } from './sources/codex.mjs'
import { scanGeminiCli } from './sources/gemini-cli.mjs'
import { scanOpencode } from './sources/opencode.mjs'
import { scanDshStore } from './sources/dsh-store.mjs'
import { dayTotal } from './aggregate.mjs'

export const SOURCE_ORDER = ['claude-code', 'codex', 'gemini-cli', 'opencode', 'dsh']

const fmt = (n) => {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
  return String(n)
}

/** 短别名(CLI/skill 友好):claude→claude-code,gemini→gemini-cli。 */
export function resolveSourceId(id) {
  if (id === 'claude') return 'claude-code'
  if (id === 'gemini') return 'gemini-cli'
  return id
}

/** 全源(或指定源)扫描;async 仅因 opencode(node:sqlite 动态 import)。 */
export async function runSources(only = 'all') {
  const wanted = only === 'all' ? SOURCE_ORDER : [resolveSourceId(only)]
  const out = []
  for (const id of wanted) {
    try {
      if (id === 'claude-code') out.push(scanClaudeCode())
      else if (id === 'codex') out.push(scanCodex())
      else if (id === 'gemini-cli') out.push(scanGeminiCli())
      else if (id === 'opencode') out.push(await scanOpencode())
      else if (id === 'dsh') out.push(scanDshStore())
      else out.push({ source: id, days: {}, detected: false, warnings: ['unknown source'], files: 0, usageEvents: 0, duplicates: 0, invalid: 0, placeholderSuspect: 0, zeroRows: 0, confidence: 'exact', parserVersion: id + '@0', status: 'experimental' })
    } catch (err) {
      out.push({
        source: id, days: {}, detected: true, files: 0, usageEvents: 0, duplicates: 0,
        invalid: 0, placeholderSuspect: 0, zeroRows: 0, confidence: 'estimated',
        parserVersion: id + '@?', status: 'experimental', failed: true,
        warnings: ['collector threw: ' + (err instanceof Error ? err.message : String(err))],
      })
    }
  }
  return out
}

/** 某源全部历史 primary 合计(报告用)。 */
export function totalPrimary(days) {
  let t = 0
  for (const d of Object.values(days)) t += dayTotal(d)
  return t
}

/**
 * doctor 文本报告。reconcile=true 时附对账计数表(SPEC §33)。
 */
export function formatDoctorReport(scans, { reconcile = false } = {}) {
  const lines = ['MADRank Node Doctor', '']
  let healthy = 0
  let warn = 0
  let errs = 0
  for (const s of scans) {
    const title = s.source + (s.status === 'experimental' ? ' (experimental)' : '')
    lines.push(title)
    lines.push('  ' + (s.detected ? '✓ detected' : '– not found'))
    if (s.detected) {
      lines.push('  ' + (s.failed ? '✗ collector failed' : '✓ collector ran'))
      lines.push('  · ' + s.files + (s.source === 'opencode' ? ' db' : ' files') + ', ' + s.usageEvents + ' usage records, ' + fmt(totalPrimary(s.days)) + ' primary tokens')
      lines.push('  · parser ' + s.parserVersion + ' · confidence ' + s.confidence)
    }
    for (const w of s.warnings) {
      lines.push('  ⚠ ' + w)
      warn += 1
    }
    if (s.failed) errs += 1
    else if (s.detected) healthy += 1
    if (reconcile && s.detected) {
      lines.push('  · reconcile: duplicates=' + s.duplicates + ' invalid=' + s.invalid +
        ' placeholder=' + s.placeholderSuspect + ' zeroRows=' + s.zeroRows)
    }
    lines.push('')
  }
  lines.push('────────────────────────')
  lines.push('Sources: ' + scans.length + ' · Healthy: ' + healthy + ' · Warnings: ' + warn + ' · Errors: ' + errs)
  return lines.join(String.fromCharCode(10))
}
