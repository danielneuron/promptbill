# PromptBill

[![CI](https://github.com/danielneuron/promptbill/actions/workflows/ci.yml/badge.svg)](https://github.com/danielneuron/promptbill/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Live Preview](https://img.shields.io/badge/Live%20Calculator-GitHub%20Pages-175cd3)](https://danielneuron.github.io/promptbill/)

**Stop eating your AI coding bill on client projects.**

PromptBill is a **100% local-first, zero-dependency, open-core** CLI & web studio that scans your local **Claude Code**, **OpenAI Codex CLI**, **Gemini CLI**, **Cline**, **Roo Code**, and **Anthropic / OpenAI / OpenRouter / Cursor CSV** usage logs, attributes every token to its **Git repository**, and turns it into **client-ready PDF & Xero/QuickBooks invoices** in 10 seconds.

![PromptBill CLI & Client PDF Invoice Preview](./assets/preview.svg)

- **Zero telemetry. Zero cloud uploads.** Your prompts, code, and usage logs never leave your machine.
- **Zero runtime dependencies.** No Puppeteer, no Chromium download — installs & runs instantly on Linux, macOS, and Windows (Node.js `>= 18`).

---

## Try It in 5 Seconds (Demo Mode)

```bash
npx github:danielneuron/promptbill scan --demo
npx github:danielneuron/promptbill ui --demo
```

Or scan your real local Claude Code (`~/.claude/projects`), Codex CLI (`~/.codex/sessions`), Gemini CLI (`~/.gemini/tmp`), and Cline / Roo Code (`globalStorage/*/tasks`) logs right away:

```bash
npx github:danielneuron/promptbill scan --days 30
npx github:danielneuron/promptbill ui
```

---

## Key Features

### Free Open-Source Core (MIT)
- **Local Multi-Tool Parsers**: Reads Claude Code JSONL (with streaming `requestId` deduplication so tokens are never double-counted), OpenAI Codex CLI JSONL (with delta tracking), Gemini CLI JSON (`~/.gemini/tmp`), and **Cline / Roo Code** task logs (`ui_messages.json` + workspace CWD extraction across VS Code, Cursor, Windsurf, and VSCodium).
- **API CSV Importer**: Import usage exports from Anthropic Console, OpenAI, OpenRouter, or Cursor (`promptbill import usage.csv --project my-client-repo`).
- **Automatic Git Repo Attribution**: Maps working directories to enclosing Git repository names via `.git/config`.
- **Up-to-Date Pricing + Custom Overrides**: Built-in 2026 pricing for Claude 4.x/3.x, GPT-5/Codex/o-series, Gemini 2.5/3, and DeepSeek — override anytime via `~/.promptbill/pricing.json`.
- **Interactive Local Studio UI**: Inspect repo spend, toggle billable repos, configure labor hours + pass-through markup + GST/VAT, and preview/download PDF invoices.
- **Standard Repo Summary CSV & JSON Export**.

### PromptBill Pro ($19 One-Time via Polar.sh)
> Pays for itself on your very first client invoice. Lifetime license (up to 3 machines), 14-day refund guarantee.

- **Unwatermarked, Branded Client-Ready PDF Invoices** (native PDF 1.4 generator).
- **Page 2 Sanitized AI Compute Audit Appendix**: Date, repo, model, token totals, USD cost & optional sanitized git commit titles — proving AI spend to clients without leaking raw code or prompts.
- **One-Click Xero & QuickBooks Online Invoice CSV Exports**.
- **Unlimited Multi-Client & Multi-Repo Profiles**.

Unlock Pro: **[Get PromptBill Pro ($19 one-time)](https://buy.polar.sh/polar_cl_nt4ZjAvyc4GPO6MTtMLon47i8uMXyr64IF2nM0Omm4A)**

```bash
promptbill activate PBILL-XXXX-XXXX-XXXX
```

---

## CLI Reference

```bash
# Scan local AI coding usage for the last 30 days
promptbill scan --days 30

# Launch interactive local studio UI (default http://127.0.0.1:4319)
promptbill ui

# Generate a client PDF invoice (AI pass-through + optional hourly engineering)
promptbill invoice \
  --client "Acme FinTech Pty Ltd" \
  --repos "acme-payments-api,acme-web-portal" \
  --hours 12 --rate 135 --markup 15 --tax 10 --currency USD \
  --audit --out acme-nov-2026.pdf

# Import OpenRouter / Anthropic / OpenAI / Cursor CSV
promptbill import openrouter-nov.csv --project acme-payments-api

# Export repo summary (Free) or Xero / QuickBooks invoice CSV (Pro)
promptbill export --format csv --out repos.csv
promptbill export --format xero --client "Acme FinTech" --repos "acme-payments-api" --out xero.csv
```

---

## Privacy & Security

PromptBill reads local JSONL/CSV files strictly on your machine. The **only** outbound network request PromptBill ever makes is when you explicitly run `promptbill activate`, `promptbill status`, or `promptbill deactivate`, which communicates solely with Polar.sh's public Customer Portal License Key API (`/v1/customer-portal/license-keys/*`).

## License

MIT — see [LICENSE](./LICENSE).
