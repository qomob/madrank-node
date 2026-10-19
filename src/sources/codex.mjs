/**
 * codex.mjs — Codex CLI 本机会话日志采集器(best-effort 口径,诚实标注)。
 *
 * 事实源:~/.codex/sessions 下(含年份子目录)的 rollout-*.jsonl,以及
 * ~/.codex/archived_sessions 下的 rollout-*.jsonl。
 * 事件行:{ timestamp, type:'event_msg', payload:{ type:'token_count',
 *         info:{ total_token_usage:{input_tokens, cached_input_tokens,
 *                output_tokens, ...}, last_token_usage:{...} } } }
 * total_token_usage 是会话累计 → 按事件顺序做差分,增量记到较晚事件的那天。
 * 模型:就近的 payload.model(turn_context 等行携带);未见则归 'codex'。
 * 口径(近似,与主口径同族):
 *   uncached input = max(0, input_tokens - cached_input_tokens)
 *     —— OpenAI usage 惯例 cached ⊆ input;若某版本日志不符,误差只影响
 *        input/cacheRead 两桶的拆分,不影响主指标(两者都不计 cache 计分)。
 *   cacheRead = cached_input_tokens;output = output_tokens。
 * 幂等:每次全量重扫 + 差分 → 同一文件状态产出相同增量(累计值不变则差为 0)。
 * 隐私红线:不读不存消息内容;只取数字桶+模型名+时间戳。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { canonicalModel } from '../aggregate.mjs'
import { emptyScanMeta } from '../trust.mjs'

export function codexSessionDirs() {
  return [
    process.env.MADRANK_CODEX_DIR ?? join(homedir(), '.codex', 'sessions'),
    join(homedir(), '.codex', 'archived_sessions'),
  ]
}

function listFiles(root) {
  const out = []
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const p = join(root, e.name)
    if (e.isDirectory()) out.push(...listFiles(p))
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p)
  }
  return out
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

function dayOf(ts) {
  if (typeof ts !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(ts)) return null
  try {
    const d = new Date(ts)
    if (Number.isNaN(d.getTime())) return null
    return d.toISOString().slice(0, 10)
  } catch {
    return null
  }
}

/**
 * @returns {{ days: Record<string, Record<string, {inputTokens:number, cacheWrite:number, cacheRead:number, outputTokens:number, requests:number}>>, files: number, usageEvents: number }}
 */
export function scanCodex(dirs = codexSessionDirs()) {
  const meta = emptyScanMeta('codex')
  const days = {}

  for (const root of dirs) {
    for (const file of listFiles(root)) {
      meta.files += 1
      let lines
      try {
        lines = readFileSync(file, 'utf8').split('\n')
      } catch {
        meta.invalid += 1
        continue
      }
      let prev = { input: 0, cached: 0, output: 0 }
      let model = 'codex'
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed.length === 0 || trimmed[0] !== '{') continue
        let ev
        try {
          ev = JSON.parse(trimmed)
        } catch {
          continue
        }
        const payload = ev?.payload
        if (payload && typeof payload.model === 'string' && payload.model.length > 0) {
          model = canonicalModel(payload.model)
        }
        if (payload?.type !== 'token_count') continue
        const total = payload?.info?.total_token_usage
        if (!total) continue
        const cur = { input: num(total.input_tokens), cached: num(total.cached_input_tokens), output: num(total.output_tokens) }
        const day = dayOf(ev.timestamp)
        if (day) {
          const dInput = cur.input - prev.input
          const dCached = cur.cached - prev.cached
          const dOutput = cur.output - prev.output
          if (dInput > 0 || dCached > 0 || dOutput > 0) {
            const bucket = (days[day] ??= {})[model] ??= {
              inputTokens: 0, cacheWrite: 0, cacheRead: 0, outputTokens: 0, requests: 0,
            }
            // uncached input = input - cached(OpenAI 惯例 cached ⊆ input;负值截 0)
            bucket.inputTokens += Math.max(0, dInput - dCached)
            bucket.cacheRead += Math.max(0, dCached)
            bucket.outputTokens += Math.max(0, dOutput)
            bucket.requests += 1
            meta.usageEvents += 1
          }
        }
        prev = cur
      }
    }
  }
  meta.detected = meta.files > 0
  meta.confidence = 'derived' // 累计计数器差分,非逐事件精确值
  if (!meta.detected) meta.warnings.push('no rollout files found under ' + dirs.join(', '))
  return { days, ...meta }
}
