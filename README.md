# @qomob/madrank-node

**Join the real AI usage ranking — from any terminal.**

```bash
npx @qomob/madrank-node join
```

That's it. The node reads usage from every AI coding client installed on your
machine, aggregates them into daily token counts, and enters you into the
[MADRank](https://madrank.ai) global ranking. No account. No content. One command.

> **The neutral usage layer for AI clients** — every vendor owns a slice of your
> usage data; this makes it comparable.

## What it measures

| Source | Local path | Status | Notes |
|---|---|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl` | verified | exact per-response usage; placeholder-output detection (GH#25941 guard) |
| Codex CLI | `~/.codex/sessions/**`, `~/.codex/archived_sessions/` | verified | cumulative counters, diffed per event |
| OpenCode | `~/.local/share/opencode/opencode.db` | verified | SQLite backend; reasoning counted on the output side |
| Gemini CLI | `~/.gemini/tmp/<hash>/chats/` | experimental | usageMetadata walker |
| DSH plugin | `~/.madrank/usage/usage-store.json` | verified | reuses the plugin's aggregates; one machine, one node |

Node >= 22.5 is only needed for the OpenCode adapter (`node:sqlite`); everything
else runs on Node >= 18. Every parser is versioned (`claude-code@1`, ...) and
carries a confidence level (exact / derived). Run `madrank-node doctor` to see
per-source health, duplicate/invalid/placeholder counts, and warnings — parser
trust is observable, not hidden.

Primary metric (identical for everyone): **7-day uncached tokens** = uncached input + cache-write + output.
Cache reads are tracked separately and never counted.

## What it shares — and never shares

**Shares (per completed UTC day):** token counts per model, request counts, a salted anonymous id.

**Never:** prompts, responses, files, tool calls, session content, API keys, anything you typed.
Today's data is never uploaded (only fully completed days). Delete everything anytime:

```bash
madrank-node delete
```

## Commands

```bash
madrank-node join           # scan + upload completed days (default command)
madrank-node scan           # local scan only, no upload
madrank-node status         # per-source 7-day totals + public mask
madrank-node doctor         # source health & parser trust report
madrank-node share          # your share link (OG social card included)
madrank-node top5           # request a private 15-minute management link
madrank-node top5 --withdraw  # withdraw your product and revoke management links
madrank-node delete         # remove your anonymous rows from MADRank
madrank-node clear-local    # clear local node state only
madrank-node reset-identity # new anonymous participant identity
```

Flags: `--dry-run` · `--days N` · `--source claude|codex|all` · `--endpoint URL` · `--yes` · `--json`

## One machine, one node

The node shares its installation id with the
[DSH MADRank plugin](https://github.com/qomob/dsh-madrank) (`~/.madrank/usage/installation-id`).
If you use both, you are still a single participant — daily totals merge by monotonic max, never double-count.

## Share your rank

`madrank-node share` prints a link like `https://madrank.ai/share/uXXXXXXXXXXXXXXXX`.
Paste it anywhere — social platforms render an auto-generated card with your rank,
7-day tokens, and top model, linking to the live leaderboard.

## Manage a Top 5 product

Run `madrank-node top5` on the device you synced. Confirm the destination before sending your installation ID. Open the link in your own browser. Anyone with the private link can act on your product until it expires or is revoked. Keep it out of screenshots, logs and public shares, including when using `--json`.

The Top 5 commands require a server with the product API. If submissions are paused, `madrank-node top5 --withdraw` still works. Withdrawing keeps the product hidden on return to the Top 5.

## Privacy architecture

- Your random installation UUID is sent over TLS only when syncing, fetching a share token, deleting data, or claiming a Top 5 product link; the server hashes it (`sha256(salt + id)`) before storing and never persists or exposes the raw UUID.
- Daily aggregates are monotonic-upserted; replaying the CLI cannot inflate your numbers.
- Ranked rows are anonymous (`••XXXX`); claiming a public identity is always opt-in, elsewhere.
- Protocol v1 is frozen and documented at [madrank.ai/privacy](https://madrank.ai/privacy).

MIT © 2026 qomob

## skills: 无安装接入

不想(或不能)安装 CLI?仓库内 `skills/madrank-sync/` 是同一 parser 的
技能打包(Claude Code `~/.claude/skills/` · DSH `~/.dsh/skills/` · Codex 见
`skills/codex/AGENTS.md`)。数字只由钉签脚本(sha256 校验)计算与上传——
agent 只展示摘要、取确认、转发结果,禁止自行算数或改数。

## skills 公开分发

技能源仓库:https://github.com/qomob/madrank-sync(公开,含 marketplace.json,
Claude Code 一行安装 + DSH 手动复制)。skill-repo/ 为本地分发镜像(已 gitignore);
上游更新经其 tools/update.mjs 从 npm tarball 拉取,防漂移。
