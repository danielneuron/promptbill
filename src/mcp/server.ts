import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { getPolarConfig } from "../config/polar.js";
import {
  exportQuickBooksInvoiceCsv,
  exportRepoSummaryCsv,
  exportXeroInvoiceCsv,
} from "../export/accounting.js";
import { buildInvoiceDocument } from "../invoice/builder.js";
import { getLocalLicenseState } from "../license/polar.js";
import { generateInvoicePdf } from "../pdf/invoice-pdf.js";
import { scanUsage } from "../scanner/scan.js";
import { loadSellerProfile } from "../storage/profiles.js";

const SERVER_NAME = "promptbill";
const SERVER_VERSION = "1.4.0";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const MCP_TOOLS = [
  {
    name: "promptbill_scan_usage",
    description:
      "Scan local AI coding logs (Claude Code, OpenAI Codex CLI, Gemini CLI, Cline, Roo Code, and imported CSVs) and return per-Git-repository token counts, sessions, models, and USD cost breakdown. 100% local-first.",
    inputSchema: {
      type: "object",
      properties: {
        days: {
          type: "number",
          description: "Limit scan to the last N days (e.g., 30).",
        },
        fromDate: {
          type: "string",
          description: "Optional inclusive start date (YYYY-MM-DD).",
        },
        toDate: {
          type: "string",
          description: "Optional inclusive end date (YYYY-MM-DD).",
        },
        repos: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of Git repository names to filter.",
        },
        demo: {
          type: "boolean",
          description: "Set true to preview with realistic demo data.",
        },
      },
    },
  },
  {
    name: "promptbill_repo_spend",
    description:
      "Get detailed AI coding spend, token usage, providers, models, and estimated pass-through billing total for a specific Git repository.",
    inputSchema: {
      type: "object",
      required: ["repo"],
      properties: {
        repo: {
          type: "string",
          description: "Git repository name (e.g., acme-payments-api).",
        },
        days: { type: "number", description: "Lookback window in days (default 30)." },
        markupPercent: { type: "number", description: "Optional pass-through handling markup % (default 15)." },
        taxPercent: { type: "number", description: "Optional GST/VAT % (default 0)." },
        demo: { type: "boolean", description: "Use sample demo data." },
      },
    },
  },
  {
    name: "promptbill_generate_invoice_pdf",
    description:
      "Generate a native PDF 1.4 client pass-through invoice combining local AI coding spend per Git repo with optional engineering labor, markup %, and GST/VAT. Writes the PDF locally on disk.",
    inputSchema: {
      type: "object",
      required: ["clientName"],
      properties: {
        clientName: { type: "string", description: "Client or company name on the invoice." },
        clientEmail: { type: "string", description: "Optional client billing email." },
        repos: {
          type: "array",
          items: { type: "string" },
          description: "Git repositories to include on this client invoice (defaults to all scanned repos).",
        },
        days: { type: "number", description: "Lookback window in days." },
        laborHours: { type: "number", description: "Optional engineering hours to include." },
        laborRate: { type: "number", description: "Optional hourly rate." },
        markupPercent: { type: "number", description: "AI compute pass-through markup % (default 0)." },
        taxPercent: { type: "number", description: "GST/VAT percentage (default 0)." },
        currency: {
          type: "string",
          enum: ["USD", "AUD", "EUR", "GBP"],
          description: "Invoice currency (default USD).",
        },
        exchangeRate: { type: "number", description: "FX multiplier from USD to currency (default 1.0)." },
        includeAuditAppendix: {
          type: "boolean",
          description: "Include Page 2 Sanitized AI Compute Audit Appendix (requires Pro/Agency license).",
        },
        outPath: {
          type: "string",
          description: "Output PDF file path (defaults to ./<invoiceNumber>.pdf).",
        },
        demo: { type: "boolean", description: "Generate invoice from demo data." },
      },
    },
  },
  {
    name: "promptbill_export_csv",
    description:
      "Export local AI coding usage as a standard Repo Summary CSV (Free) or as a ready-to-import Xero or QuickBooks Online invoice CSV (Pro/Agency).",
    inputSchema: {
      type: "object",
      properties: {
        format: {
          type: "string",
          enum: ["csv", "xero", "quickbooks"],
          description: "Export format (default csv).",
        },
        clientName: { type: "string", description: "Client name for Xero/QuickBooks invoice rows." },
        repos: {
          type: "array",
          items: { type: "string" },
          description: "Git repositories to include.",
        },
        days: { type: "number", description: "Lookback window in days." },
        markupPercent: { type: "number", description: "Pass-through markup %." },
        taxPercent: { type: "number", description: "Tax / GST %." },
        outPath: { type: "string", description: "Optional file path to write the CSV." },
        demo: { type: "boolean", description: "Export from demo data." },
      },
    },
  },
] as const;

function asStringArray(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const items = val.map((v) => String(v).trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function asNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function handleMcpRequest(req: JsonRpcRequest): JsonRpcResponse | null {
  // Notifications carry no id and must not receive a response.
  if (req.id === undefined) {
    return null;
  }

  const id = req.id;

  if (req.method === "initialize") {
    const clientVersion =
      typeof req.params?.protocolVersion === "string"
        ? req.params.protocolVersion
        : "2024-11-05";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: clientVersion,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      },
    };
  }

  if (req.method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (req.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }

  if (req.method === "tools/call") {
    const toolName = String(req.params?.name || "");
    const args = (req.params?.arguments as Record<string, unknown> | undefined) ?? {};
    const polar = getPolarConfig();
    const lic = getLocalLicenseState();

    try {
      if (toolName === "promptbill_scan_usage") {
        const scan = scanUsage({
          demo: Boolean(args.demo),
          days: args.days !== undefined ? asNumber(args.days) : undefined,
          fromDate: typeof args.fromDate === "string" ? args.fromDate : undefined,
          toDate: typeof args.toDate === "string" ? args.toDate : undefined,
          repoFilter: asStringArray(args.repos),
        });
        const summary = {
          tier: lic.tier,
          isDemo: scan.isDemo,
          totalCostUsd: scan.totalCostUsd,
          totalTokens: scan.totalTokens,
          totalSessions: scan.totalSessions,
          totalRequests: scan.totalRequests,
          repos: scan.repos,
          models: scan.models,
          warnings: scan.warnings,
        };
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] },
        };
      }

      if (toolName === "promptbill_repo_spend") {
        const repo = String(args.repo || "").trim();
        if (!repo) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: "Missing required argument: repo" }],
            },
          };
        }
        const scan = scanUsage({
          demo: Boolean(args.demo),
          days: args.days !== undefined ? asNumber(args.days, 30) : 30,
          repoFilter: [repo],
        });
        const markupPercent = asNumber(args.markupPercent, 15);
        const taxPercent = asNumber(args.taxPercent, 0);
        const markupUsd = Math.round(((scan.totalCostUsd * markupPercent) / 100) * 100) / 100;
        const subtotalUsd = Math.round((scan.totalCostUsd + markupUsd) * 100) / 100;
        const taxUsd = Math.round(((subtotalUsd * taxPercent) / 100) * 100) / 100;
        const totalUsd = Math.round((subtotalUsd + taxUsd) * 100) / 100;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    repo,
                    matched: scan.repos[0] ?? null,
                    models: scan.models,
                    billingEstimateUsd: {
                      aiComputeUsd: scan.totalCostUsd,
                      markupPercent,
                      markupUsd,
                      taxPercent,
                      taxUsd,
                      totalUsd,
                    },
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        };
      }

      if (toolName === "promptbill_generate_invoice_pdf") {
        const clientName = String(args.clientName || "").trim();
        if (!clientName) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: "Missing required argument: clientName" }],
            },
          };
        }
        const scan = scanUsage({
          demo: Boolean(args.demo),
          days: args.days !== undefined ? asNumber(args.days) : undefined,
        });
        const rawCur = String(args.currency || "USD").toUpperCase();
        const currency = (["USD", "AUD", "EUR", "GBP"].includes(rawCur)
          ? rawCur
          : "USD") as "USD" | "AUD" | "EUR" | "GBP";
        const doc = buildInvoiceDocument({
          scan,
          currency,
          exchangeRate: asNumber(args.exchangeRate, 1),
          seller: loadSellerProfile(),
          client: {
            name: clientName,
            email: typeof args.clientEmail === "string" ? args.clientEmail : undefined,
          },
          repos: asStringArray(args.repos),
          laborHours: asNumber(args.laborHours, 0),
          laborRate: asNumber(args.laborRate, 0),
          markupPercent: asNumber(args.markupPercent, 0),
          taxPercent: asNumber(args.taxPercent, 0),
          includeAuditAppendix: Boolean(args.includeAuditAppendix),
          isPro: lic.active,
        });
        const pdf = generateInvoicePdf(doc);
        const outPath = path.resolve(
          typeof args.outPath === "string" && args.outPath.trim()
            ? args.outPath.trim()
            : `${doc.invoiceNumber}.pdf`,
        );
        fs.writeFileSync(outPath, pdf);

        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    path: outPath,
                    bytes: pdf.length,
                    invoiceNumber: doc.invoiceNumber,
                    currency: doc.currency,
                    subtotal: doc.subtotal,
                    markupAmount: doc.markupAmount,
                    taxAmount: doc.taxAmount,
                    total: doc.total,
                    tier: lic.tier,
                    watermarked: !lic.active,
                    auditAppendixIncluded: lic.active && doc.includeAuditAppendix,
                    ...(lic.active
                      ? {}
                      : {
                          proCheckoutUrl: polar.checkoutUrl,
                          agencyCheckoutUrl: polar.agencyCheckoutUrl,
                        }),
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        };
      }

      if (toolName === "promptbill_export_csv") {
        const format = String(args.format || "csv").toLowerCase();
        if ((format === "xero" || format === "quickbooks") && !lic.active) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [
                {
                  type: "text",
                  text: `Exporting "${format}" accounting CSV requires PromptBill Pro ($19 one-time: ${polar.checkoutUrl}) or Agency Team ($49 one-time: ${polar.agencyCheckoutUrl}).`,
                },
              ],
            },
          };
        }
        const scan = scanUsage({
          demo: Boolean(args.demo),
          days: args.days !== undefined ? asNumber(args.days) : undefined,
          repoFilter: asStringArray(args.repos),
        });
        let csv: string;
        if (format === "csv") {
          csv = exportRepoSummaryCsv(scan);
        } else if (format === "xero" || format === "quickbooks") {
          const doc = buildInvoiceDocument({
            scan,
            seller: loadSellerProfile(),
            client: { name: String(args.clientName || "Client") },
            repos: asStringArray(args.repos),
            markupPercent: asNumber(args.markupPercent, 0),
            taxPercent: asNumber(args.taxPercent, 0),
            isPro: true,
          });
          csv = format === "xero" ? exportXeroInvoiceCsv(doc) : exportQuickBooksInvoiceCsv(doc);
        } else {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: `Unsupported format: ${format}` }],
            },
          };
        }

        if (typeof args.outPath === "string" && args.outPath.trim()) {
          const outPath = path.resolve(args.outPath.trim());
          fs.writeFileSync(outPath, csv, "utf8");
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify({ path: outPath, format, bytes: csv.length }) }],
            },
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: csv }] },
        };
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

/**
 * Starts the PromptBill stdio Model Context Protocol (MCP) server (JSON-RPC 2.0).
 */
export function startMcpStdioServer(): void {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      const errResp: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      };
      process.stdout.write(`${JSON.stringify(errResp)}\n`);
      return;
    }
    const resp = handleMcpRequest(parsed);
    if (resp) {
      process.stdout.write(`${JSON.stringify(resp)}\n`);
    }
  });
}
