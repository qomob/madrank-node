/**
 * identity.mjs — 身份与本地状态(与 DSH 插件共享,一人一节点)。
 *
 * 关键决策:installation-id 与 dsh-madrank 插件共用同一文件
 * (~/.madrank/usage/installation-id)。同一台机器上插件与本 CLI
 * 是同一个节点 —— 服务端 (anonId, date) 单调 upsert 保证按日取
 * 最大值,不双计(anonId 相同即同一行 usage_days)。
 * 原始安装 UUID 仅通过 TLS 传输用于上报、whoami、删除与 Top 5 认领;
 * 服务端加盐哈希后才落库,永不以明文存储或对外返回(protocol v1)。
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { homedir } from 'node:os'

export function dataDir() {
  return process.env.MADRANK_USAGE_DIR ?? join(homedir(), '.madrank', 'usage')
}

export function installationIdPath() {
  return join(dataDir(), 'installation-id')
}

/** 读取或创建安装 ID(与插件同源同格式:一行 UUID)。 */
export function readOrCreateInstallationId() {
  const file = installationIdPath()
  try {
    const v = readFileSync(file, 'utf8').trim()
    if (v.length >= 8) return v
  } catch { /* not yet created */ }
  const id = randomUUID()
  mkdirSync(dataDir(), { recursive: true })
  writeFileSync(file, id + '\n', { mode: 0o600 })
  return id
}

// ── node 自有状态(不影响插件文件) ─────────────────────────────

/**
 * @typedef {Object} NodeState
 * @property {1} stateVersion
 * @property {Record<string, {total: number, at: number}>} uploadedTotals 已上报日 → 服务端已知总量
 * @property {string} [shareToken] whoami 返回的分享令牌(服务端加盐哈希 id)
 * @property {string} [maskAnon]
 * @property {string} [endpoint]
 */

const STATE_FILE = 'node-state.json'

export function emptyState() {
  return { stateVersion: 1, uploadedTotals: {} }
}

/** @returns {NodeState} */
export function loadState() {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir(), STATE_FILE), 'utf8'))
    if (raw && raw.stateVersion === 1 && typeof raw.uploadedTotals === 'object') return raw
  } catch { /* 损坏即重建:状态非事实源 */ }
  return emptyState()
}

/** @param {NodeState} s */
export function saveState(s) {
  mkdirSync(dataDir(), { recursive: true })
  const tmp = join(dataDir(), STATE_FILE + '.tmp')
  writeFileSync(tmp, JSON.stringify(s))
  renameSync(tmp, join(dataDir(), STATE_FILE))
}

/** 日 yyyy-mm-dd(UTC,已完成日上界)。 */
export function yesterdayYmd(now = Date.now()) {
  return new Date(now - 86_400_000).toISOString().slice(0, 10)
}

/**
 * clear-local(SPEC §37):只清本机派生数据(node 状态 + 诊断),
 * 不动 installation-id、不动源 CLI 数据、不动插件 store。
 * 返回被删除的文件列表。
 */
export function clearLocalState() {
  const removed = []
  for (const f of [join(dataDir(), 'node-state.json'), join(dataDir(), 'diagnostics')]) {
    try {
      if (existsSync(f)) {
        rmSync(f, { recursive: true, force: true })
        removed.push(f)
      }
    } catch { /* 尽力而为 */ }
  }
  return removed
}

/**
 * reset-identity(SPEC §36):删除安装身份 → 下次运行生成新参与者。
 * ⚠ 该文件与 DSH 插件共享:重置后插件同轮同步即以新身份上报(旧节点冻结)。
 * 返回是否删除了已有身份。
 */
export function resetIdentity() {
  const f = installationIdPath()
  try {
    if (existsSync(f)) {
      rmSync(f, { force: true })
      return true
    }
  } catch { /* fallthrough */ }
  return false
}
