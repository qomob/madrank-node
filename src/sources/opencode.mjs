/**
 * opencode.mjs — OpenCode 采集器(parser: opencode@1;SQLite 后端)。
 *
 * 事实源:~/.local/share/opencode/opencode.db(OpenCode v1.14+ 已从文件存储
 * 迁移到 SQLite,ccusage#966 实锤 → 版本/后端感知是硬要求)。
 * 实测 schema:message(id, session_id, time_created, time_updated, data JSON);
 * data = { role, tokens: { total, input, output, reasoning, cache:{read,write} },
 *          modelID, providerID, ... },且 input+output+reasoning = total(disjoint)。
 *
 * 口径(附录 A-6):
 *   inputTokens  = tokens.input
 *   outputTokens = tokens.output + tokens.reasoning   ← reasoning 归输出侧
 *   cacheRead    = tokens.cache.read;cacheWrite = tokens.cache.write
 *   requests     = total>0 的行数;全零行(进行中/占位)剔除并计数
 * 依赖:node:sqlite(Node ≥22.5;不可用时检测告警降级,不硬崩 —— SPEC §28)。
 * 隐私红线:SELECT 仅 time_created + data;data 只取 tokens/modelID 字段。
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { canonicalModel } from '../aggregate.mjs'
import { emptyScanMeta } from '../trust.mjs'

export function opencodeDbPath() {
  return process.env.MADRANK_OPENCODE_DB ?? join(homedir(), '.local', 'share', 'opencode', 'opencode.db')
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

async function loadSqlite() {
  // ESM:动态 import;.mjs 无 require —— 不可用时返回 null 优雅降级
  try {
    return await import('node:sqlite')
  } catch {
    return null
  }
}

/**
 * 异步入口(bin 用 await 调用)。readOnly 打开;WAL 库只读打开安全。
 */
export async function scanOpencode(dbPath = opencodeDbPath()) {
  const meta = emptyScanMeta('opencode')
  const days = {}
  if (!existsSync(dbPath)) {
    meta.warnings.push('no opencode.db at ' + dbPath)
    return { days, ...meta }
  }
  meta.detected = true

  const mod = await loadSqlite()
  if (!mod) {
    meta.warnings.push('node:sqlite unavailable (requires Node >= 22.5); source skipped')
    return { days, ...meta }
  }

  let db
  try {
    db = new mod.DatabaseSync(dbPath, { readOnly: true })
  } catch (e) {
    meta.warnings.push('cannot open db: ' + (e instanceof Error ? e.message : String(e)))
    return { days, ...meta }
  }

  try {
    const rows = db.prepare('SELECT time_created, data FROM message ORDER BY time_created').all()
    meta.files = 1
    for (const row of rows) {
      let data
      try {
        data = JSON.parse(row.data)
      } catch {
        meta.invalid += 1
        continue
      }
      const tokens = data?.tokens
      if (!tokens || typeof tokens !== 'object') continue
      const input = num(tokens.input)
      const output = num(tokens.output)
      const reasoning = num(tokens.reasoning)
      if (input === 0 && output === 0 && reasoning === 0 && num(tokens.cache?.read) === 0) {
        meta.zeroRows += 1 // 进行中/占位行
        continue
      }
      const t = typeof row.time_created === 'number' ? row.time_created : 0
      if (t <= 0) {
        meta.invalid += 1
        continue
      }
      const day = new Date(t).toISOString().slice(0, 10)
      const model = canonicalModel(
        typeof data.modelID === 'string' && data.modelID.length > 0 ? data.modelID : 'opencode-unknown',
      )
      const bucket = (days[day] ??= {})[model] ??= {
        inputTokens: 0, cacheWrite: 0, cacheRead: 0, outputTokens: 0, requests: 0,
      }
      bucket.inputTokens += input
      bucket.outputTokens += output + reasoning
      bucket.cacheRead += num(tokens.cache?.read)
      bucket.cacheWrite += num(tokens.cache?.write)
      bucket.requests += 1
      meta.usageEvents += 1
    }
  } catch (e) {
    meta.warnings.push('query failed: ' + (e instanceof Error ? e.message : String(e)))
  } finally {
    try { db.close() } catch { /* 只读连接,关闭失败无害 */ }
  }
  meta.confidence = 'exact'
  return { days, ...meta }
}
