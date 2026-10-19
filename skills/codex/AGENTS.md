# MADRank usage reporting — Codex instructions

If the user asks to report their AI usage to MADRank (join the real usage ranking)
without installing the CLI:

1. Check whether the pinned collector is available:
   `node <skillDir>/scripts/collect.mjs --dry-run` (this repo's skills/madrank-sync).
2. Verify its sha256 pin before any sync (see skills/madrank-sync/README.md).
3. Show the dry-run summary verbatim; get explicit confirmation; then run
   `node <skillDir>/scripts/collect.mjs --sync --yes`.
4. Prefer the CLI when already installed: `npx -y @qomob/madrank-node join`.

Hard rules:
- Only the script computes and uploads numbers. Never derive token totals
  yourself from sessions, never construct or alter the payload.
- Never upload without explicit user confirmation.
- Never read, quote, or relay prompts, responses, files, or tool arguments.
- If no node runtime is available, refuse measured sync rather than estimating.
