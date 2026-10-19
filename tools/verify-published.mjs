// verify-published.mjs — 校验「仓库钉签 = npm 已发布产物」(rebuild-vs-published)。
// 用法:node tools/verify-published.mjs [version]  缺省 latest
// 判定:发布 tarball 内 collect.mjs 的 sha256 必须等于仓库钉签 collect.mjs.sha256。
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const version = process.argv[2] ?? 'latest'
const meta = await (await fetch('https://registry.npmjs.org/@qomob%2fmadrank-node/' + version)).json()
const v = meta.version
const buf = Buffer.from(await (await fetch(meta.dist.tarball)).arrayBuffer())
const tar = gunzipSync(buf)
const WANT = 'package/skills/madrank-sync/scripts/collect.mjs'
let data = null
let off = 0
while (off + 512 <= tar.length) {
  const name = tar.toString('utf8', off, off + 100).replace(/\0.*$/, '')
  const size = parseInt(tar.toString('utf8', off + 124, off + 136).replace(/\0.*$/, '').trim(), 8) || 0
  if (name === WANT) data = tar.subarray(off + 512, off + 512 + size)
  off += 512 + Math.ceil(size / 512) * 512
}
if (!data) { console.error('published tarball missing ' + WANT); process.exit(1) }
const published = createHash('sha256').update(data).digest('hex')
const pinned = readFileSync(join(root, 'skills', 'madrank-sync', 'scripts', 'collect.mjs.sha256'), 'utf8').trim().split(/\s+/)[0]
console.log('version   : ' + v)
console.log('published : ' + published)
console.log('pinned    : ' + pinned)
if (published === pinned) { console.log('VERDICT: PASS — 仓库钉签 = npm 发布产物'); process.exit(0) }
console.error('VERDICT: FAIL — 钉签漂移!请重新 build-skill 并发布。')
process.exit(1)
