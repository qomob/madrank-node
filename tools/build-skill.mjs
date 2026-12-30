/**
 * build-skill.mjs — 打包技能采集器为自包含单文件 + 钉签 sha256。
 *
 * 产物:skills/madrank-sync/scripts/collect.mjs(+ collect.mjs.sha256)
 * 执行:node tools/build-skill.mjs(仓库根/madrank-node 目录均可,依赖根部 rolldown)
 */
import { rolldown } from 'rolldown'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const pkgRoot = join(here, '..')
const SCRIPT_OUT = join(pkgRoot, 'skills', 'madrank-sync', 'scripts', 'collect.mjs')
const SHA_OUT = SCRIPT_OUT + '.sha256'

const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'))
const BANNER = [
  '// MADRank sync skill collector — @qomob/madrank-node@' + pkg.version,
  '// Single self-contained artifact; do not edit by hand.',
  '// sha256 pins this file; collect.mjs refuses --sync on mismatch.',
].join('\n')

mkdirSync(dirname(SCRIPT_OUT), { recursive: true })

const bundle = await rolldown({
  input: join(pkgRoot, 'src', 'skill-entry.mjs'),
  platform: 'node',
  transform: {
    define: {
      __MADRANK_NODE_VERSION__: JSON.stringify(pkg.version),
    },
  },
})
await bundle.write({ file: SCRIPT_OUT, format: 'esm', banner: BANNER })

const out = readFileSync(SCRIPT_OUT, 'utf8')
if (!out.includes('REFUSED: collect.mjs hash does not match')) {
  throw new Error('integrity gate missing from bundle — aborting')
}
if (!out.includes('skill:')) {
  throw new Error('channel clientVersion missing from bundle — aborting')
}
const sha = createHash('sha256').update(out).digest('hex')
writeFileSync(SHA_OUT, sha + '  collect.mjs\n')

console.log('[build-skill] wrote', SCRIPT_OUT, statSync(SCRIPT_OUT).size, 'bytes')
console.log('[build-skill] sha256', sha)
