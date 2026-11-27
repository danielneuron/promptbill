# Launch Drafts for PromptBill (Ready Once Polar.sh Checkout URL Is Live)

> Keep every post honest, non-spammy, and compliant with each community's rules (e.g., Show HN rules, Reddit self-promotion guidelines).

---

## 1. Hacker News — Show HN

**Title:** `Show HN: PromptBill – Local-first CLI turning Claude Code & Codex logs into client invoices`

**URL:** `https://github.com/danielneuron/promptbill`

**Comment:**
Hi HN! I built PromptBill because freelance engineers and small dev shops are now spending $150–$600/month on Claude Code, Codex CLI, Cursor, and API tokens for client repos—and usually just eating that cost because attributing tokens per Git repository and attaching a clean itemized invoice is tedious.

What it does:
- 100% local-first, zero runtime dependencies, zero telemetry (nothing ever leaves your machine).
- Parses local Claude Code (`~/.claude/projects/**/*.jsonl`, with streaming `requestId` deduplication so tokens aren't double-counted) and OpenAI Codex CLI (`~/.codex/sessions/**/*.jsonl`, computing cumulative deltas), plus imports Anthropic/OpenAI/OpenRouter/Cursor CSVs.
- Resolves every session's `cwd` to its enclosing Git repo via `.git/config`.
- Generates native PDF 1.4 invoices directly in Node (no Puppeteer/Chromium) combining optional hourly labor + AI compute pass-through + configurable markup & GST/VAT.

The core CLI, repo attribution, local web dashboard, and standard CSV export are MIT open-source (`npx promptbill ui --demo` to try it immediately with sample data). I sell an optional $19 one-time Pro license (via Polar.sh) that removes the PDF watermark and adds Xero/QuickBooks invoice CSV exports, unlimited client profiles, and a sanitized Page 2 audit appendix (dates, repos, models, token counts, and commit titles—no prompts/code).

Would love feedback on other AI coding log formats (Aider, OpenCode, Gemini CLI, Windsurf) you'd like parsed natively!

---

## 2. Reddit (r/ClaudeAI / r/SideProject / r/freelance — post ONLY on permitted Showoff/Self-Promo days)

**Title:** `I built a free, 100% local CLI that maps Claude Code & Codex spend to Git repos and generates client pass-through invoices`

**Body:**
If you're freelancing or running a tiny dev shop, you've probably noticed Claude Code / Codex / Cursor bills quietly creeping up to $200–$500/month across client projects.

Tools like `ccusage` are great for personal token charts, but when a client asks *"how much AI compute went into our repo this month?"* or you want to add an itemized AI compute pass-through line item onto your invoice, you end up wrestling with spreadsheets.

So I built **PromptBill** (MIT open-source core, zero runtime dependencies, 100% offline):
- Scans `~/.claude/projects` & `~/.codex/sessions` (plus Anthropic/OpenAI/OpenRouter/Cursor CSV exports)
- Automatically attributes spend to each Git repo
- Launches a clean local web dashboard (`npx promptbill ui --demo`) to preview & export itemized PDF invoices (with optional hourly labor, pass-through markup %, and GST/VAT)

GitHub: https://github.com/danielneuron/promptbill  
Live calculator / docs: https://danielneuron.github.io/promptbill/

(Full disclosure: the CLI, local web UI, repo attribution, and repo CSV are free/MIT. There's an optional $19 one-time Pro key if you want unwatermarked PDFs, a sanitized client audit appendix, and Xero/QuickBooks CSV exports.)

Happy to add parsers for whatever other coding agents people are using!

---

## 3. Dev.to / Hashnode Technical Post

**Title:** `How to Stop Eating Your AI Coding Bill: Attributing Claude Code & Codex Token Spend per Git Repo`
- Walk through the exact technical quirks of parsing Claude Code streaming JSONL (`requestId` deduplication), Codex cumulative `total_token_usage` deltas, `.git/config` worktree resolution, and writing a zero-dependency native PDF 1.4 generator in TypeScript.
- Link cleanly to `https://github.com/danielneuron/promptbill` and `https://danielneuron.github.io/promptbill/`.
