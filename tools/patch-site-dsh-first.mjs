// dev-only:DSH-first 平衡(2026-09-04 方向定案后的一次性网页调整)。
import { readFileSync, writeFileSync } from 'node:fs'
let failed = 0
const rep = (p, oldLines, newLines) => {
  let s = readFileSync(p, 'utf8')
  const o = oldLines.join('\n')
  if (!s.includes(o)) { console.error('NOT FOUND ' + p + ': ' + o.slice(0, 60)); failed++; return }
  writeFileSync(p, s.replace(o, newLines.join('\n')))
  console.log('OK ' + p)
}

// 1. footer:补公开仓库链接(插件仓 + 技能仓;私有主仓不加)
rep('components/layout/site-footer.tsx',
  [
    '<nav className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] font-bold tracking-widest text-zinc-500">',
    '<Link href="/privacy" className="hover:text-white">PRIVACY</Link>',
  ],
  [
    '<div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] text-zinc-600">',
    '<a href="https://github.com/qomob/dsh-madrank" target="_blank" rel="noreferrer noopener" className="hover:text-zinc-400">GITHUB · DSH PLUGIN</a>',
    '<a href="https://github.com/qomob/madrank-sync" target="_blank" rel="noreferrer noopener" className="hover:text-zinc-400">GITHUB · SYNC SKILL</a>',
    '</div>',
    '<nav className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] font-bold tracking-widest text-zinc-500">',
    '<Link href="/privacy" className="hover:text-white">PRIVACY</Link>',
  ])

// 2. 首页五源卡:DSH 置顶 + OFFICIAL CLIENT,标题 DSH-first
rep('app/page.tsx',
  [
    '          <h2 className="mt-4 text-2xl font-extrabold tracking-tight sm:text-3xl">',
    '            WORKS WITH THE AI YOU ALREADY USE.',
    '          </h2>',
  ],
  [
    '          <h2 className="mt-4 text-2xl font-extrabold tracking-tight sm:text-3xl">',
    '            DSH FIRST. EVERY AI CLIENT NEXT.',
    '          </h2>',
  ])

rep('app/page.tsx',
  [
    "            {[",
    '              { t: "CLAUDE CODE", s: "verified" },',
    '              { t: "CODEX", s: "verified" },',
    '              { t: "OPENCODE", s: "verified" },',
    '              { t: "GEMINI CLI", s: "experimental" },',
    '              { t: "DSH", s: "verified" },',
    '            ].map((c) => (',
  ],
  [
    "            {[",
    '              { t: "DSH", s: "verified", o: "OFFICIAL CLIENT" },',
    '              { t: "CLAUDE CODE", s: "verified" },',
    '              { t: "CODEX", s: "verified" },',
    '              { t: "OPENCODE", s: "verified" },',
    '              { t: "GEMINI CLI", s: "experimental" },',
    '            ].map((c) => (',
  ])

rep('app/page.tsx',
  [
    '                <div className="text-xs font-bold tracking-[0.2em] text-zinc-200">{c.t}</div>',
  ],
  [
    '                <div className="text-xs font-bold tracking-[0.2em] text-zinc-200">{c.t}</div>',
    '                {c.o && <div className="mt-1 text-[9px] font-bold uppercase tracking-widest text-emerald-300">{c.o}</div>}',
  ])

// 3. 首页说明文案:DSH 官方客户端为第一通道
rep('app/page.tsx',
  [
    '            One command reads every AI coding client on your machine — no silo, no',
    '            vendor dashboard needed. Local detection, local aggregation, opt-in sync.',
  ],
  [
    '            The <b className="text-zinc-200">DSH plugin is the official client</b> — zero-config,',
    '            always on. The same node also reads every other AI client on your machine:',
  ])

// 4. install 页 DSH 通道:升为推荐 + 仓库链接
rep('app/install/page.tsx',
  [
    '          <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-[0.25em] text-zinc-500">',
    '            Using DeepSeek Harness? (DSH plugin path)',
    '          </summary>',
  ],
  [
    '          <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-[0.25em] text-emerald-300">',
    '            ★ RECOMMENDED · DeepSeek Harness official plugin (DSH path)',
    '          </summary>',
  ])

rep('app/install/page.tsx',
  [
    '            <p className="mt-2 text-[11px] leading-relaxed text-zinc-600">',
    '              Add the entry to cordis.patch.yml, then restart DSH. Same node as',
    '              the CLI — one machine, one participant.',
    '            </p>',
  ],
  [
    '            <p className="mt-2 text-[11px] leading-relaxed text-zinc-600">',
    '              Add the entry to cordis.patch.yml, then restart DSH. Same node as',
    '              the CLI — one machine, one participant. Public source:',
    '              <a href="https://github.com/qomob/dsh-madrank" target="_blank" rel="noreferrer noopener" className="underline text-zinc-400 hover:text-zinc-200">github.com/qomob/dsh-madrank</a>',
    '            </p>',
  ])

console.log(failed === 0 ? 'PATCH DONE' : 'FAILED ' + failed)
process.exitCode = failed === 0 ? 0 : 1