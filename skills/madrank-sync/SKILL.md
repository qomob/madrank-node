---
name: madrank-sync
description: Use when the user wants to report their measured AI usage to MADRank, or asks to sync/join the MADRank usage ranking without installing anything. Runs the pinned collect.mjs script; the script — not the agent — computes and uploads numbers.
---

# MADRank sync

Report the user's measured AI usage to MADRank (opt-in, daily aggregates only).
Works with Claude Code, Codex, OpenCode, Gemini CLI and DSH local logs on this machine.

## Flow (execute in order, exactly)

1. Run the bundled script in dry-run mode:

   ```bash
   node scripts/collect.mjs --dry-run
   ```

   (If both `scripts/collect.mjs` and `scripts/collect.mjs.sha256` are present,
   verify the pin before anything else: `shasum -a 256 scripts/collect.mjs`
   must equal the value in `collect.mjs.sha256`. Report any mismatch and stop.)

2. Show the user the **complete summary exactly as the script printed it**. No
   rephrasing of numbers, no rounding.

3. Ask for **explicit confirmation** of the upload (which days, how many tokens).
   Wait for a clear yes. Never upload without it.

4. On explicit confirmation, run:

   ```bash
   node scripts/collect.mjs --sync --yes
   ```

5. Relay the server's rank/share output **verbatim** to the user.

## Hard rules — never violate

- **The script is the only thing that computes, verifies, and uploads usage.**
  Never compute token totals yourself from transcripts, never construct a
  payload, never alter or even re-type a number that the script printed or
  returned. If the output looks wrong, stop and say so — do not "fix" it.
- **Never upload without `--yes`** and without the user's explicit consent.
  The script also refuses on its own.
- **Content is off-limits.** Never read, quote, summarize, or repeat prompts,
  responses, files, or tool arguments. The script only counts tokens.
- **Today's data is never uploaded** (the script enforces the completed-UTC-day
  rule). Do not try to include it.
- **No node runtime → refuse**, do not approximate. If the script cannot run,
  tell the user a measured sync is not possible in this environment.
- If the pinned hash check fails, refuse `--sync` and report the mismatch —
  a tampered collector must never run.

## Optional

- Multi-machine: `--channel=` marks the reporting client (default
  `claude-code`; e.g. `--channel=cursor`). Only letters, digits and dashes.
- Privacy: `madrank-node delete` (if the CLI is available) or the site's
  delete flow removes the anonymous rows. Local logs are never modified.
