/**
 * dev-only:madrank.ai 定位对齐补丁(中立 Usage Layer)。
 * 执行:node madrank-node/tools/site-align.mjs(仓库根)
 */
import { readFileSync, writeFileSync } from 'node:fs'

const R = (p) => readFileSync(p, 'utf8')
const W = (p, s) => writeFileSync(p, s)
let failed = 0
const rep = (p, oldS, newS) => {
  const s = R(p)
  if (!s.includes(oldS)) {
    console.error('NOT FOUND in ' + p + ': ' + oldS.slice(0, 70).replace(/\n/g, ' / '))
    failed++
    return
  }
  W(p, s.replace(oldS, newS))
  console.log('OK ' + p)
}

// ── 1. header / 2. footer ─────────────────────────────────────────
rep('components/layout/site-header.tsx',
  `  { href: "/dsh", label: "DSH MADRANK" },
  { href: "/install", label: "INSTALL", },`,
  `  { href: "/how-it-works", label: "HOW IT WORKS" },
  { href: "/install", label: "INSTALL" },`)

rep('components/layout/site-footer.tsx',
  `            <Link href="/llm-rank" className="hover:text-white">LLM RANK</Link>
            <Link href="/dsh" className="hover:text-white">DSH MADRANK</Link>
            <Link href="/install" className="hover:text-white">INSTALL</Link>`,
  `            <Link href="/llm-rank" className="hover:text-white">LLM RANK</Link>
            <Link href="/install" className="hover:text-white">INSTALL</Link>`)

// ── 3. redirects ──────────────────────────────────────────────────
rep('next.config.ts',
  `      { source: "/api/admin/:path*", destination: "/", permanent: false },`,
  `      { source: "/api/admin/:path*", destination: "/", permanent: false },
      // v0.2:DSH 插件降级为 adapter,入口统一到 install(中立 Usage Layer 定位)
      { source: "/dsh", destination: "/install", permanent: true },`)

// ── 4. rank CTA ───────────────────────────────────────────────────
rep('app/rank/page.tsx',
  `            INSTALL DSH MADRANK →
          </Link>`,
  `            JOIN IN ONE COMMAND →
          </Link>`)

// ── 5. home 05 区 ─────────────────────────────────────────────────
rep('app/page.tsx',
  `      {/* 05 · DSH MADRANK */}
      <section id="dsh" className="border-t border-white/5 px-4 py-20">
        <div className="mx-auto max-w-4xl">
          <p className="text-xs font-bold tracking-[0.3em] text-emerald-300">
            THE MADRANK MEASUREMENT LAYER
          </p>
          <h2 className="mt-4 text-2xl font-extrabold tracking-tight sm:text-3xl">
            MEASURE YOUR REAL AI USAGE.
          </h2>
          <p className="mt-4 max-w-2xl text-sm leading-relaxed text-zinc-400">
            MADRank works through DSH MADRank — the official plugin for measuring
            supported AI usage inside DeepSeek Harness.
            <br />
            Use AI normally. DSH measures usage. MADRank ranks it.
          </p>

          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { t: "TRACK", d: "Measure supported AI Token usage automatically." },
              { t: "AGGREGATE", d: "Turn activity into daily usage totals." },
              { t: "SYNC", d: "Send aggregate usage data to MADRank." },
              { t: "RANK", d: "See your position in the public ranking." },
            ].map((c) => (
              <div key={c.t} className="rounded-xl border border-white/10 bg-[#0b0b0c] px-5 py-6">
                <div className="text-xs font-bold tracking-[0.25em] text-emerald-300">{c.t}</div>
                <p className="mt-2 text-sm leading-relaxed text-zinc-400">{c.d}</p>
              </div>
            ))}
          </div>

          <div className="mt-8 flex flex-col items-start gap-3 sm:flex-row">
            <Link
              href="/install"
              className="rounded-lg bg-emerald-400 px-6 py-3 text-sm font-bold text-black transition hover:bg-emerald-300"
            >
              INSTALL DSH MADRANK →
            </Link>
            <Link
              href="/how-it-works"
              className="rounded-lg border border-white/15 px-6 py-3 text-sm font-bold text-zinc-200 transition hover:border-white/30"
            >
              LEARN HOW IT WORKS →
            </Link>
          </div>
        </div>
      </section>`,
  `      {/* 05 · SUPPORTED CLIENTS */}
      <section id="sources" className="border-t border-white/5 px-4 py-20">
        <div className="mx-auto max-w-4xl">
          <p className="text-xs font-bold tracking-[0.3em] text-emerald-300">
            THE NEUTRAL USAGE LAYER FOR AI
          </p>
          <h2 className="mt-4 text-2xl font-extrabold tracking-tight sm:text-3xl">
            WORKS WITH THE AI YOU ALREADY USE.
          </h2>
          <p className="mt-4 max-w-2xl text-sm leading-relaxed text-zinc-400">
            One command reads every AI coding client on your machine — no silo, no
            vendor dashboard needed. Local detection, local aggregation, opt-in sync.
            Run <code className="text-zinc-200">madrank-node doctor</code> anytime to see
            per-client health.
          </p>

          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {[
              { t: "CLAUDE CODE", s: "verified" },
              { t: "CODEX", s: "verified" },
              { t: "OPENCODE", s: "verified" },
              { t: "GEMINI CLI", s: "experimental" },
              { t: "DSH", s: "verified" },
            ].map((c) => (
              <div key={c.t} className="rounded-xl border border-white/10 bg-[#0b0b0c] px-5 py-6 text-center">
                <div className="text-xs font-bold tracking-[0.2em] text-zinc-200">{c.t}</div>
                <div className={
                  "mt-3 inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest " +
                  (c.s === "verified" ? "text-emerald-300" : "text-amber-300")
                }>
                  <span className={"h-1.5 w-1.5 rounded-full " + (c.s === "verified" ? "bg-emerald-400" : "bg-amber-400")} />
                  {c.s}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-8 flex flex-col items-start gap-3 sm:flex-row">
            <Link
              href="/install"
              className="rounded-lg bg-emerald-400 px-6 py-3 text-sm font-bold text-black transition hover:bg-emerald-300"
            >
              JOIN IN ONE COMMAND →
            </Link>
            <Link
              href="/how-it-works"
              className="rounded-lg border border-white/15 px-6 py-3 text-sm font-bold text-zinc-200 transition hover:border-white/30"
            >
              LEARN HOW IT WORKS →
            </Link>
          </div>
        </div>
      </section>`)

// ── 6. home FINAL CTA ─────────────────────────────────────────────
rep('app/page.tsx',
  `            INSTALL DSH MADRANK →
          </Link>
          <Link
            href="/rank"
            className="rounded-lg border border-white/15 px-7 py-3.5 text-sm font-bold text-zinc-200 transition hover:border-white/30"
          >
            VIEW RANKING`,
  `            JOIN IN ONE COMMAND →
          </Link>
          <Link
            href="/rank"
            className="rounded-lg border border-white/15 px-7 py-3.5 text-sm font-bold text-zinc-200 transition hover:border-white/30"
          >
            VIEW RANKING`)

// ── 7. how-it-works 重写 ──────────────────────────────────────────
rep('app/how-it-works/page.tsx',
  `export const metadata: Metadata = {
  title: "How MADRank Works",
  description:
    "Use AI normally. DSH measures Token usage. MADRank aggregates it and ranks the network by real usage volume. Usage Rank ≠ Capability Rank.",
  alternates: { canonical: "/how-it-works" },
};

const STEPS = [
  { tag: "USE", body: "Use AI normally through supported DSH workflows." },
  { tag: "MEASURE", body: "DSH MADRank measures supported Token usage automatically." },
  { tag: "AGGREGATE", body: "MADRank works with aggregate usage totals rather than content." },
  { tag: "RANK", body: "The network is ranked by real usage volume. Model totals become the LLM Rank." },
];`,
  `export const metadata: Metadata = {
  title: "How MADRank Works",
  description:
    "One command reads usage from every AI coding client (Claude Code, Codex, OpenCode, Gemini CLI, DSH). MADRank aggregates it locally and ranks the network by real usage volume. Usage Rank ≠ Capability Rank.",
  alternates: { canonical: "/how-it-works" },
};

const STEPS = [
  { tag: "USE", body: "Use AI normally — Claude Code, Codex, OpenCode, Gemini CLI, DSH. Anything you already run." },
  { tag: "DETECT", body: "MADRank Node finds the clients on your machine and reads their local usage records. Nothing leaves the device." },
  { tag: "AGGREGATE", body: "Daily token counts per model are computed locally. One command — npx @qomob/madrank-node — is the whole install." },
  { tag: "RANK", body: "On opt-in, completed UTC days enter the public ranking. Run madrank-node doctor to see per-client health and parser trust." },
];`)

rep('app/how-it-works/page.tsx',
  `          INSTALL DSH MADRANK →
        </Link>`,
  `          JOIN IN ONE COMMAND →
        </Link>`)

// ── 8. privacy ────────────────────────────────────────────────────
rep('app/privacy/page.tsx',
  `<>
            <strong className="text-zinc-300">Usage aggregates — only if you opt in.</strong>{" "}
            With the plugin installed and ranking enabled, your device sends one daily
            report per completed UTC day: a random anonymous participant ID, the date, and
            per-model token counts with request counts. That is the entire payload.
          </>,`,
  `<>
            <strong className="text-zinc-300">Usage aggregates — only if you opt in.</strong>{" "}
            With MADRank Node (or the DSH plugin) installed and ranking enabled, your
            device sends one daily report per completed UTC day: a random anonymous
            participant ID, the date, and per-model token counts with request counts.
            That is the entire payload.
          </>,
          <>
            <strong className="text-zinc-300">Local session files — read, never sent.</strong>{" "}
            The node reads your local AI session logs (Claude Code, Codex, OpenCode,
            Gemini CLI) purely to count tokens and model names. Those files never leave
            your device; today's usage is never transmitted either.
          </>,`)

rep('app/privacy/page.tsx',
  `      <p className="mt-2 text-xs uppercase tracking-widest text-zinc-500">
        Effective September 3, 2026 · madrank.ai
      </p>`,
  `      <p className="mt-2 text-xs uppercase tracking-widest text-zinc-500">
        Effective September 4, 2026 · madrank.ai
      </p>`)

console.log(failed === 0 ? 'ALL EDITS DONE' : 'FAILED: ' + failed)
process.exitCode = failed === 0 ? 0 : 1
