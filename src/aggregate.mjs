/**
 * aggregate.mjs — 多来源日聚合 → Usage Protocol v1 wire payload。
 *
 * wire 契约(冻结,与服务端 lib/usage/protocol.ts 一致):
 *   { anonId, schemaVersion: 1, sourceClientVersion,
 *     days: [{ date, models: { <name>: { input, cacheRead, output, requests } } }] }
 *   input = uncached input + cache-write(计费口径;与 dsh-madrank sync.ts 同式)
 *   days[].models 是 OBJECT 映射(不是数组;P0-2 联调抓出的形状坑)
 */

import { readFileSync } from 'node:fs'

function readPackageVersion() {
  return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
}

export const USAGE_SCHEMA_VERSION = 1
export const NODE_CLIENT_VERSION = typeof __MADRANK_NODE_VERSION__ === 'string'
  ? __MADRANK_NODE_VERSION__
  : readPackageVersion()
/** 协议单请求上限(服务端 INGEST_MAX_DAYS_PER_REQUEST)。 */
export const MAX_DAYS_PER_REQUEST = 30

/**
 * 模型身份轻量归一(SPEC §12:只做身份归一,不做价格归一)。
 * 规则:剥 provider 前缀("anthropic/claude-opus-4-6" → "claude-opus-4-6")。
 * 服务端 llm-rank 另有完整 registry,此处只减少模型动物园的重复键。
 */
export function canonicalModel(name) {
  if (typeof name !== 'string' || name.length === 0) return 'unknown'
  const bare = name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name
  return bare.trim().length > 0 ? bare.trim() : name
}

/**
 * 合并多个来源的 days 映射(同日同模型累加)。
 * @param {Array<Record<string, Record<string, {inputTokens:number, cacheWrite:number, cacheRead:number, outputTokens:number, requests:number}>>>} sources
 */
export function mergeDays(sources) {
  /** @type {Record<string, Record<string, {inputTokens:number, cacheWrite:number, cacheRead:number, outputTokens:number, requests:number}>>} */
  const merged = {}
  for (const days of sources) {
    for (const [ymd, models] of Object.entries(days)) {
      const day = (merged[ymd] ??= {})
      for (const [name, b] of Object.entries(models)) {
        const t = (day[name] ??= { inputTokens: 0, cacheWrite: 0, cacheRead: 0, outputTokens: 0, requests: 0 })
        t.inputTokens += b.inputTokens ?? 0
        t.cacheWrite += b.cacheWrite ?? 0
        t.cacheRead += b.cacheRead ?? 0
        t.outputTokens += b.outputTokens ?? 0
        t.requests += b.requests ?? 0
      }
    }
  }
  return merged
}

/** 某日主指标总量(uncached input + cache-write + output;与 wire / 排名口径一致)。 */
export function dayTotal(models) {
  let t = 0
  for (const b of Object.values(models)) {
    t += (b.inputTokens ?? 0) + (b.cacheWrite ?? 0) + (b.outputTokens ?? 0)
  }
  return t
}

/** 聚合形状 → wire payload 的 days 段(≤30 日/请求由 sync 分块)。 */
export function composeDaysWire(days, dates) {
  return dates.map((ymd) => ({
    date: ymd,
    models: Object.fromEntries(
      Object.entries(days[ymd]).map(([name, b]) => [
        name,
        {
          input: (b.inputTokens ?? 0) + (b.cacheWrite ?? 0), // 计费口径:cache-write 属输入侧
          cacheRead: b.cacheRead ?? 0,
          output: b.outputTokens ?? 0,
          requests: b.requests ?? 0,
        },
      ]),
    ),
  }))
}

/**
 * 待上传日选择:已完成日(≤ yesterday)、可选回看窗口、跳过未增长日。
 * 返回 { toSend, skipped } —— 本地已知总量 ≥ 当前总量(缩水)或相等的日不重传。
 */
export function selectPendingDays(days, state, opts = {}) {
  const { maxYmd, limitDays } = opts
  const all = Object.keys(days)
    .filter((d) => d <= maxYmd)
    .sort()
  const capped = typeof limitDays === 'number' && limitDays > 0 ? all.slice(-limitDays) : all
  const toSend = []
  const skipped = []
  for (const ymd of capped) {
    const total = dayTotal(days[ymd])
    const known = state.uploadedTotals[ymd]?.total
    if (known !== undefined && total <= known) {
      skipped.push({ ymd, total, known, reason: total < known ? 'shrunk' : 'unchanged' })
      continue
    }
    toSend.push(ymd)
  }
  return { toSend, skipped }
}
