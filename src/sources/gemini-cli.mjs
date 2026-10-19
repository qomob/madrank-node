/**
 * gemini-cli.mjs — Gemini CLI 会话采集器(parser: gemini-cli@1,experimental)。
 *
 * 事实源:~/.gemini/tmp/<projectHash>/chats/*.json(官方 session-management:
 * 本地保存 conversation history / tool executions / token usage)。
 * 形态:会话 JSON 内各 model turn 携带 usageMetadata:
 *   { promptTokenCount, candidatesTokenCount?, cachedContentTokenCount?,
 *     thoughtsTokenCount? }(Gemini API 惯例:prompt 含 cached,cached 单列)
 *
 * 本机无会话样本 → 按 tolerant walker 实现:深度遍历,凡出现
 * usageMetadata 形状节点即计一事件;模型名取遍历路径上最近的 model 字符串。
 * 口径(SPEC §11):
 *   inputTokens = max(0, prompt - cached)   ← adapter 明确提供,caliber 不猜
 *   cacheRead   = cached
 *   outputTokens = candidates + thoughts    ← thoughts(推理)归输出侧(附录 A-6)
 * 隐私红线:walker 只识别 usageMetadata/model 键,不收集任何内容字段。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { canonicalModel } from '../aggregate.mjs'
import { emptyScanMeta } from '../trust.mjs'

export function geminiTmpDir() {
  return process.env.MADRANK_GEMINI_DIR ?? join(homedir(), '.gemini', 'tmp')
}

function listChatFiles(root) {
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
    if (e.isDirectory()) {
      // 仅进入 <hash>/chats/ 子树
      const sub = e.isDirectory() ? safeList(p) : []
      for (const s of sub) {
        if (s.isDirectory() && s.name === 'chats') {
          for (const f of safeList(join(p, s.name))) {
            if (f.isFile() && f.name.endsWith('.json')) out.push(join(p, s.name, f.name))
          }
        }
      }
    }
  }
  return out
}

function safeList(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

function isUsageNode(v) {
  return typeof v === 'object' && v !== null
    && typeof v.promptTokenCount === 'number' && Number.isFinite(v.promptTokenCount)
}

/** 深度遍历:收集 usageMetadata 节点;沿途记住最近的 model 字符串。 */
function walk(node, model, out) {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, model, out)
    return
  }
  if (typeof node !== 'object' || node === null) return
  let nextModel = model
  if (typeof node.model === 'string' && node.model.length > 0) nextModel = node.model
  if (isUsageNode(node)) {
    out.push({ usage: node, model: nextModel })
    return // usageMetadata 叶子不再下钻
  }
  for (const v of Object.values(node)) walk(v, nextModel, out)
}

export function scanGeminiCli(dir = geminiTmpDir()) {
  const meta = emptyScanMeta('gemini-cli')
  const days = {}
  const files = listChatFiles(dir)
  meta.files = files.length
  meta.detected = files.length > 0
  meta.confidence = 'derived' // 无本机样本;文档形态推断(experimental)

  for (const file of files) {
    let root
    try {
      root = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      meta.invalid += 1
      continue
    }
    const found = []
    walk(root, 'gemini-unknown', found)
    for (const { usage, model } of found) {
      const prompt = num(usage.promptTokenCount)
      const cached = num(usage.cachedContentTokenCount)
      const candidates = num(usage.candidatesTokenCount)
      const thoughts = num(usage.thoughtsTokenCount)
      if (prompt === 0 && cached === 0 && candidates === 0 && thoughts === 0) {
        meta.zeroRows += 1
        continue
      }
      const ts = typeof usage.timestamp === 'string' ? usage.timestamp : null
      // 无逐事件时间戳:退到文件 mtime 无法同步取得 → 归 unknown 日并告警(诚实优先)
      let day = null
      if (ts) {
        try { day = new Date(ts).toISOString().slice(0, 10) } catch { day = null }
      } else {
        day = fileDayHeuristic(file)
      }
      if (!day) {
        meta.invalid += 1
        continue
      }
      const key = canonicalModel(model)
      const bucket = (days[day] ??= {})[key] ??= {
        inputTokens: 0, cacheWrite: 0, cacheRead: 0, outputTokens: 0, requests: 0,
      }
      bucket.inputTokens += Math.max(0, prompt - cached)
      bucket.cacheRead += cached
      bucket.outputTokens += candidates + thoughts
      bucket.requests += 1
      meta.usageEvents += 1
    }
  }
  if (!meta.detected) meta.warnings.push('no chat files found under ' + dir + ' (experimental adapter)')
  return { days, ...meta }
}

/** 无时间戳时的降级:从文件名(常含时间戳前缀)提取日期;失败返回 null。 */
function fileDayHeuristic(file) {
  const m = file.match(/(20\d{2})-?(\d{2})-?(\d{2})/)
  return m ? m[1] + '-' + m[2] + '-' + m[3] : null
}
