/**
 * sync.mjs — 上传循环(退避重试 + 状态回写 + race 消费)。
 *
 * 语义对齐 dsh-madrank sync.ts:
 * - 只上传已完成 UTC 日(当天永不外发 —— selectPendingDays 已过滤);
 * - 幂等:本地状态 + 服务端 (anonId, date) 单调 upsert 双保险;
 * - 失败退避(1s/3s/9s ×3),网络异常不丢状态(仅成功请求回写);
 * - race 段宽容解析:缺 shape 只影响展示,不影响上传判定。
 */
import { USAGE_SCHEMA_VERSION, NODE_CLIENT_VERSION, MAX_DAYS_PER_REQUEST, composeDaysWire, dayTotal } from './aggregate.mjs'

export const DEFAULT_ENDPOINT = 'https://madrank.ai/api/usage/ingest'

/** @returns {{rank:number,total:number,topPct:number}|null} */
export function parseRaceMe(raw) {
  const me = raw?.me
  if (typeof me !== 'object' || me === null) return null
  const { rank, total, topPct } = me
  if (![rank, total, topPct].every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  return { rank, total, topPct }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 上传选定日期(30 日/请求分块)。
 * @param {{ anonId: string, days: any, dates: string[], endpoint?: string, fetchImpl?: typeof fetch, clientVersion?: string, onProgress?: (info: {sent: number, total: number}) => void }} args
 * @returns {Promise<{ outcomes: Array<{date:string, ok:boolean, detail?:string}>, race: any, raceMe: null | {rank:number,total:number,topPct:number} }>}
 */
export async function uploadDays({ anonId, days, dates, endpoint = DEFAULT_ENDPOINT, fetchImpl = fetch, clientVersion, onProgress }) {
  const outcomes = []
  let race = null
  let raceMe = null
  const chunks = []
  for (let i = 0; i < dates.length; i += MAX_DAYS_PER_REQUEST) {
    chunks.push(dates.slice(i, i + MAX_DAYS_PER_REQUEST))
  }
  let sent = 0
  for (const chunk of chunks) {
    const body = {
      anonId,
      schemaVersion: USAGE_SCHEMA_VERSION,
      sourceClientVersion: clientVersion ?? NODE_CLIENT_VERSION,
      days: composeDaysWire(days, chunk),
    }
    let ok = false
    let lastErr = ''
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      try {
        const res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (res.ok) {
          ok = true
          try {
            const parsed = await res.json()
            if (parsed && typeof parsed === 'object') race = parsed.race ?? race
          } catch { /* race 缺位不影响上传 */ }
          for (const date of chunk) outcomes.push({ date, ok: true })
        } else {
          lastErr = 'http ' + res.status
          if (res.status >= 400 && res.status < 500 && res.status !== 429) break // 4xx(限流除外)不重试
          await sleep(1000 * 3 ** attempt)
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err)
        await sleep(1000 * 3 ** attempt)
      }
    }
    if (!ok) {
      for (const date of chunk) outcomes.push({ date, ok: false, detail: lastErr })
      break // 后续块等下次运行(状态未回写,自然重试)
    }
    sent += chunk.length
    onProgress?.({ sent, total: dates.length })
  }
  raceMe = parseRaceMe(race)
  return { outcomes, race, raceMe }
}

/** 成功后回写状态(逐日总量)。 */
export function recordUploaded(state, days, dates) {
  for (const ymd of dates) {
    state.uploadedTotals[ymd] = { total: dayTotal(days[ymd]), at: Date.now() }
  }
}
