/**
 * claude-code.mjs — Claude Code 本机会话日志采集器(parser: claude-code@1)。
 *
 * 事实源:~/.claude/projects/<projectDir>/<sessionId>.jsonl(Claude Code 官方落盘)。
 * 每行一个事件;只消费 type === 'assistant' 且 message.usage 存在的行:
 *   message.usage = { input_tokens, cache_creation_input_tokens,
 *                     cache_read_input_tokens, output_tokens, ... }
 * 口径映射(protocol v1 / 与 dsh-madrank caliber 同族):
 *   inputTokens = input_tokens;cacheWrite = cache_creation_input_tokens;
 *   cacheRead = cache_read_input_tokens;outputTokens = output_tokens;
 *   requests = usage 事件行数(一行 = 一次真实 API 响应)
 *
 * Trust 层(SPEC §9-10,附录 A-7;背景 GH#25941:部分版本落盘
 * output_tokens 为 placeholder 恒 1-2):
 * - placeholder 检测:output ≤ 2 且内容序列化 >200 字符 → 计入 placeholderSuspect;
 *   数值仍计数(影响可忽略),源置信度按占比降级 derived 并在 doctor 显著标注
 * - 幂等:按顶层 uuid 去重(重放/续传重复行不计);模型键经 canonicalModel 归一
 * 隐私红线:不读不存 message.content 文本(仅取其序列化长度做 placeholder 判据);
 * 只取数字桶 + 模型名 + 时间戳。Parse only fields you need。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { canonicalModel } from '../aggregate.mjs'
import { emptyScanMeta, isClaudePlaceholder, sourceConfidence } from '../trust.mjs'

export function claudeProjectsDir() {
  return process.env.MADRANK_CLAUDE_DIR ?? join(homedir(), '.claude', 'projects')
}

/** 递归收集 *.jsonl(项目目录一层 + 兼容更深嵌套)。 */
function listTranscriptFiles(root) {
  const out = []
  let stack
  try {
    stack = readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of stack) {
    if (e.name.startsWith('.')) continue
    const p = join(root, e.name)
    if (e.isDirectory()) out.push(...listTranscriptFiles(p))
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p)
  }
  return out
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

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
 * 扫描全部 transcript,产出 per-day per-model 桶 + 信任元数据。
 */
export function scanClaudeCode(dir = claudeProjectsDir()) {
  const meta = emptyScanMeta('claude-code')
  const files = listTranscriptFiles(dir)
  meta.files = files.length
  meta.detected = files.length > 0
  const days = {}
  const seen = new Set()

  for (const file of files) {
    let lines
    try {
      lines = readFileSync(file, 'utf8').split('\n')
    } catch {
      meta.invalid += 1 // 单文件不可读:记录,不拖垮整体
      continue
    }
    for (const line of lines) {
      const trimmed = line.trim()
      if (trimmed.length === 0 || trimmed[0] !== '{') continue
      let ev
      try {
        ev = JSON.parse(trimmed)
      } catch {
        meta.invalid += 1
        continue
      }
      if (ev?.type !== 'assistant') continue
      const usage = ev?.message?.usage
      if (!usage || typeof usage !== 'object') continue
      const day = dayOf(ev.timestamp)
      if (!day) continue
      const uuid = typeof ev.uuid === 'string' ? ev.uuid : file + ':' + trimmed.length
      if (seen.has(uuid)) {
        meta.duplicates += 1 // 幂等:重放/rewind 重复落盘只计一次
        continue
      }
      seen.add(uuid)

      // placeholder 判据只取内容长度,不保留内容本身
      let contentLen = 0
      try {
        contentLen = JSON.stringify(ev.message.content ?? '').length
      } catch { /* 长度缺省 = 0,不影响判据 */ }
      if (isClaudePlaceholder(usage, contentLen)) meta.placeholderSuspect += 1

      const model = canonicalModel(
        typeof ev?.message?.model === 'string' && ev.message.model.length > 0
          ? ev.message.model
          : 'claude-unknown',
      )
      const bucket = (days[day] ??= {})[model] ??= {
        inputTokens: 0, cacheWrite: 0, cacheRead: 0, outputTokens: 0, requests: 0,
      }
      bucket.inputTokens += num(usage.input_tokens)
      bucket.cacheWrite += num(usage.cache_creation_input_tokens)
      bucket.cacheRead += num(usage.cache_read_input_tokens)
      bucket.outputTokens += num(usage.output_tokens)
      bucket.requests += 1
      meta.usageEvents += 1
    }
  }

  meta.confidence = sourceConfidence(meta.usageEvents, meta.placeholderSuspect, 'exact')
  if (meta.placeholderSuspect > 0) {
    meta.warnings.push(
      meta.placeholderSuspect + ' event(s) with placeholder-shaped output_tokens (GH#25941 pattern); ' +
      'values kept, source confidence downgraded to ' + meta.confidence,
    )
  }
  if (!meta.detected) meta.warnings.push('no transcripts found under ' + dir)
  return { days, ...meta }
}
