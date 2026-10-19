/**
 * dsh-store.mjs — DSH 插件聚合投影读取器(parser: dsh@1)。
 *
 * 事实源:~/.madrank/usage/usage-store.json(dsh-madrank 插件的本地派生聚合:
 * sessions → days → models 四桶;成熟链路的口径复用,不重新解析宿主日志)。
 *
 * 双上传不双计:插件与 CLI 共享 installation-id(同一 anonId);
 * 两边对同一日的数字由服务端 (anonId, date) 单调幂等取最大值吸收。
 *
 * 隐私红线:只读聚合数字;不含任何会话内容(该文件本身就没有内容字段)。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalModel } from '../aggregate.mjs'
import { emptyScanMeta } from '../trust.mjs'
import { dataDir } from '../identity.mjs'

export function dshStorePath() {
  return join(dataDir(), 'usage-store.json')
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

export function scanDshStore(file = dshStorePath()) {
  const meta = emptyScanMeta('dsh')
  const days = {}
  if (!existsSync(file)) {
    meta.warnings.push('no plugin store at ' + file + ' (DSH plugin not installed/not used)')
    return { days, ...meta }
  }
  meta.detected = true
  meta.files = 1

  let store
  try {
    store = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    meta.invalid += 1
    meta.warnings.push('usage-store.json unreadable; source skipped')
    return { days, ...meta }
  }

  const sessions = store?.sessions
  if (typeof sessions !== 'object' || sessions === null) {
    meta.warnings.push('usage-store.json has no sessions; nothing to read')
    return { days, ...meta }
  }

  for (const session of Object.values(sessions)) {
    const sessionDays = session?.days
    if (typeof sessionDays !== 'object' || sessionDays === null) continue
    for (const [ymd, day] of Object.entries(sessionDays)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) continue
      const models = day?.models
      if (typeof models !== 'object' || models === null) continue
      for (const [rawName, b] of Object.entries(models)) {
        const key = canonicalModel(rawName)
        const bucket = (days[ymd] ??= {})[key] ??= {
          inputTokens: 0, cacheWrite: 0, cacheRead: 0, outputTokens: 0, requests: 0,
        }
        bucket.inputTokens += num(b.inputTokens)
        bucket.outputTokens += num(b.outputTokens)
        bucket.cacheRead += num(b.cacheReadTokens)
        bucket.cacheWrite += num(b.cacheWriteTokens)
        bucket.requests += num(b.requests)
        meta.usageEvents += 1
      }
    }
  }
  meta.confidence = 'exact'
  return { days, ...meta }
}
