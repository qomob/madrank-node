/**
 * share.mjs — whoami + 分享链接构建。
 *
 * whoami:POST /api/usage/whoami { anonId: 原始安装 ID }
 *   → { ok, maskAnon, shareToken }。shareToken = 服务端加盐哈希后的
 *   节点 id(u+16hex)。它只标识一个匿名节点,不含任何账户信息;
 *   持有者可查看该节点的公开榜数据(榜面本就公开,token 只是地址)。
 * 分享链接指向 /share/<token>?utm_source=... —— 页面 OG 图由
 * /api/og/usage 动态渲染(社交平台自动作为配图),内含 madrank.ai 榜单入口。
 */

export function whoamiEndpointFrom(ingestEndpoint) {
  return ingestEndpoint.replace(/\/api\/usage\/ingest\/?$/, '/api/usage/whoami')
}

export function siteOriginFrom(ingestEndpoint) {
  try {
    return new URL(ingestEndpoint).origin
  } catch {
    return 'https://madrank.ai'
  }
}

/** token 形状校验(与服务端 lib/share.ts 同规则):u + 16 hex。 */
export function isValidShareToken(t) {
  return typeof t === 'string' && /^u[0-9a-f]{16}$/.test(t)
}

/**
 * @returns {Promise<{ok: boolean, maskAnon?: string, shareToken?: string, detail?: string}>}
 */
export async function fetchShareToken(anonId, ingestEndpoint, fetchImpl = fetch) {
  const url = whoamiEndpointFrom(ingestEndpoint)
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ anonId }),
    })
    if (!res.ok) return { ok: false, detail: 'http ' + res.status }
    const body = await res.json()
    if (!isValidShareToken(body?.shareToken)) return { ok: false, detail: 'bad token shape' }
    return { ok: true, maskAnon: body.maskAnon, shareToken: body.shareToken }
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) }
  }
}

export function buildShareUrl(shareToken, ingestEndpoint, utmSource = 'node-cli') {
  const base = siteOriginFrom(ingestEndpoint)
  const token = isValidShareToken(shareToken) ? shareToken : ''
  const path = token ? '/share/' + token : '/rank'
  return base + path + '?utm_source=' + encodeURIComponent(utmSource) + '&utm_campaign=usage-node'
}

/** 分享文案(绝对数字版:N=1 时也成立;排名存在时附 #rank)。 */
export function buildShareText({ total7d, rank, participants, model }) {
  const fmt = (n) => {
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
    return String(n)
  }
  let text = total7d > 0
    ? 'My real AI usage last 7 days: ' + fmt(total7d) + ' tokens'
    : 'I joined the real AI usage ranking'
  if (total7d > 0 && model) text += ' (mostly ' + model + ')'
  text += ' — measured, not self-reported.'
  if (typeof rank === 'number' && typeof participants === 'number' && participants > 1) {
    text += ' Rank #' + rank + '/' + participants + ' on MADRank.'
  } else {
    text += ' Where do you rank?'
  }
  return text
}

/** /api/usage/me 取数:服务器权威的本人 7 天总额/排名/窗口(修复本地缓存陈旧导致分享数字与 OG/榜页不一致)。 */
export function meUrlFrom(endpointOrOrigin, token) {
  try {
    return new URL(endpointOrOrigin).origin + '/api/usage/me?t=' + token
  } catch {
    return 'https://madrank.ai/api/usage/me?t=' + token
  }
}

export async function fetchRaceMe(endpointOrOrigin, token, fetchImpl = fetch) {
  // 与插件 src/whoami.ts 同语义:participants 必需,me 可为 null(未上榜),形状不符 → null
  if (!isValidShareToken(token)) return null
  try {
    const res = await fetchImpl(meUrlFrom(endpointOrOrigin, token), { headers: { accept: 'application/json' } })
    if (!res.ok) return null
    const b = await res.json()
    if (typeof b?.participants !== 'number' || !Number.isFinite(b.participants)) return null
    const me = b?.me
    const rank = me?.rank
    const total = me?.total
    const topPct = me?.topPct
    if (me !== null && me !== undefined) {
      const nums = [rank, total, topPct]
      if (!nums.every((v) => typeof v === 'number' && Number.isFinite(v))) return null
    }
    return {
      participants: b.participants,
      windowStart: typeof b?.windowStart === 'string' ? b.windowStart : undefined,
      windowEnd: typeof b?.windowEnd === 'string' ? b.windowEnd : undefined,
      topModel: typeof b?.topModel === 'string' ? b.topModel : undefined,
      me: me === null || me === undefined ? null : { rank, total, topPct },
    }
  } catch {
    return null
  }
}
