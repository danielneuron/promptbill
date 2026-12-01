# PromptBill MCP Server — Cline / LLM Installation Guide

PromptBill is a **100% local-first, zero-dependency** MCP server (`stdio`) that scans local AI coding logs (Claude Code, OpenAI Codex CLI, Gemini CLI, Cline, Roo Code, and CSV exports), attributes spend to Git repositories, and generates itemized client PDF & Xero/QuickBooks invoices locally.

## Prerequisites

- **Node.js `>= 18`**
- **No API keys or remote databases required** (100% offline local-first execution; zero runtime npm dependencies)

## Cline MCP Settings (`cline_mcp_settings.json`)

Add the following entry under `"mcpServers"`:

```json
{
  "mcpServers": {
    "promptbill": {
      "command": "npx",
      "args": ["-y", "github:danielneuron/promptbill", "mcp"],
      "disabled": false,
      "autoApprove": [
        "promptbill_scan_usage",
        "promptbill_repo_spend"
      ]
    }
  }
}
```

### Alternative Global Install

```bash
npm install -g git+https://github.com/danielneuron/promptbill.git
```

Then configure `"command": "promptbill"` and `"args": ["mcp"]`.

## Verification Command

Verify the JSON-RPC 2.0 `initialize` + `tools/list` handshake in one shell command:

```bash
printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"cline-verify","version":"1.0"}}}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n' | npx -y github:danielneuron/promptbill mcp
```

## Available MCP Tools (4)

| Tool | Description | Read-Only |
| :--- | :--- | :---: |
| `promptbill_scan_usage` | Scan local Claude Code, Codex CLI, Gemini CLI, Cline/Roo Code & CSV logs by Git repo | Yes |
| `promptbill_repo_spend` | Get detailed AI spend, tokens, models & pass-through estimate for a repository | Yes |
| `promptbill_generate_invoice_pdf` | Generate native PDF 1.4 client pass-through invoice locally | No |
| `promptbill_export_csv` | Export standard Repo CSV (Free) or Xero/QuickBooks invoice CSV (Pro/Agency) | No |

## MCP Prompts (2)

- `monthly-client-invoice` — Scan 30-day AI spend for a client's repos and generate an itemized PDF invoice.
- `repo-cost-audit` — Break down highest-cost Git repositories and unbilled client compute.

## Free MIT vs Optional Pro / Agency

All CLI scanning, repo attribution, local demo UI, CSV repo export, and watermarked PDF invoice generation are MIT open-source and require **no license key**. Optional Pro (`$19` one-time) / Agency (`$49` one-time) unlocks unwatermarked PDFs, Page 2 Sanitized Compute Audit Appendix, and Xero/QuickBooks CSV exports via `promptbill activate <KEY>`.
