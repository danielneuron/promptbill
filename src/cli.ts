#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { getPolarConfig } from "./config/polar.js";
import {
  exportQuickBooksInvoiceCsv,
  exportRepoSummaryCsv,
  exportXeroInvoiceCsv,
} from "./export/accounting.js";
import {
  inspectWorktrees,
  installWorktreeHook,
  pruneWorktreeMappings,
  recordWorktreeMapping,
} from "./git/repo-mapper.js";
import { buildInvoiceDocument } from "./invoice/builder.js";
import {
  activatePolarLicense,
  deactivatePolarLicense,
  getLocalLicenseState,
  validatePolarLicense,
} from "./license/polar.js";
import { parseUsageCsv, saveImportedRecords } from "./parsers/csv-importer.js";
import { generateInvoicePdf } from "./pdf/invoice-pdf.js";
import { mergeScanResults, scanUsage } from "./scanner/scan.js";
import type { ScanResult } from "./types.js";
import {
  loadClients,
  loadSellerProfile,
  removeClient,
  saveClient,
  saveSellerProfile,
} from "./storage/profiles.js";
import { startUiServer } from "./ui/server.js";
import { startMcpStdioServer } from "./mcp/server.js";

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("-")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (token === "-h") {
      flags.help = true;
    } else if (token === "-v") {
      flags.version = true;
    } else {
      positionals.push(token);
    }
  }

  const command = positionals[0] || "help";
  return { command, positionals: positionals.slice(1), flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function numFlag(flags: Record<string, string | boolean>, key: string, fallback = 0): number {
  const v = strFlag(flags, key);
  if (!v) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function padRight(s: string, len: number): string {
  return s.length >= len ? s.slice(0, len) : s + " ".repeat(len - s.length);
}

function padLeft(s: string, len: number): string {
  return s.length >= len ? s : " ".repeat(len - s.length) + s;
}

function printHelp(): void {
  const { checkoutUrl, agencyCheckoutUrl } = getPolarConfig();
  console.log(`PromptBill v1.8.0 — Local-First AI Coding Cost Attribution & Client Invoice Studio

Usage:
  promptbill scan [--days 30] [--repo <name>] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--orphan-minutes 45] [--json] [--demo]
  promptbill merge <scan1.json> <scan2.json> [...] [--out merged.json] [--repos "r1,r2"]
  promptbill ui [--port 4319] [--demo]
  promptbill mcp
  promptbill worktree record [dir] [--json]
  promptbill worktree status [--orphan-minutes 45] [--json]
  promptbill worktree install-hook [repo-dir]
  promptbill worktree prune [--days 30]
  promptbill invoice --client "<name>" [--from-scan merged.json] [--repos "r1,r2"] [--hours 10 --rate 125]
                     [--markup 15] [--tax 10] [--currency USD|AUD|EUR|GBP] [--fx 1.0] [--audit] [--out invoice.pdf] [--demo]
  promptbill export --format csv|xero|quickbooks|json [--from-scan merged.json] [--client "<name>"] [--repos "r1,r2"] [--out file] [--demo]
  promptbill import <usage.csv> [--project <name>]
  promptbill clients list|add|remove [options]
  promptbill seller --name "<studio>" [--email "..."] [--tax-id "..."] [--payment "..."]
  promptbill activate <POLAR_LICENSE_KEY>
  promptbill deactivate
  promptbill status

100% local-first: your logs, prompts, and code never leave your machine.
Solo Pro ($19 one-time, 3 machines): ${checkoutUrl}
Agency Team ($49 one-time, 25 machines + team rollup): ${agencyCheckoutUrl}`);
}

async function main(): Promise<void> {
  const { command, positionals, flags } = parseArgv(process.argv.slice(2));
  if (flags.version) {
    console.log("promptbill 1.8.0");
    return;
  }
  if (flags.help || command === "help") {
    printHelp();
    return;
  }

  const demo = Boolean(flags.demo);

  if (command === "scan" || command === "demo") {
    const isDemo = demo || command === "demo";
    const repoArg = strFlag(flags, "repo") || strFlag(flags, "repos");
    const scan = scanUsage({
      demo: isDemo,
      days: numFlag(flags, "days", 0) || undefined,
      fromDate: strFlag(flags, "from"),
      toDate: strFlag(flags, "to"),
      repoFilter: repoArg ? repoArg.split(",") : undefined,
    });

    if (flags.json) {
      console.log(JSON.stringify(scan, null, 2));
      return;
    }

    const lic = getLocalLicenseState();
    console.log(
      `\nPromptBill Scan ${isDemo ? "(DEMO DATA) " : ""}[${lic.tier.toUpperCase()}] — ${scan.repos.length} repo(s), ${scan.totalSessions} session(s), $${scan.totalCostUsd.toFixed(2)} USD\n`,
    );
    if (scan.repos.length > 0) {
      console.log(
        `${padRight("REPOSITORY", 28)} ${padLeft("SESS", 6)} ${padLeft("TOKENS", 14)} ${padLeft("COST (USD)", 12)}  MODELS`,
      );
      console.log("-".repeat(86));
      for (const r of scan.repos) {
        console.log(
          `${padRight(r.repoName, 28)} ${padLeft(String(r.sessions), 6)} ${padLeft(
            r.totalTokens.toLocaleString("en-US"),
            14,
          )} ${padLeft(`$${r.costUsd.toFixed(2)}`, 12)}  ${r.models.slice(0, 2).join(", ")}`,
        );
      }
      console.log("-".repeat(86));
      console.log(
        `${padRight("TOTAL", 28)} ${padLeft(String(scan.totalSessions), 6)} ${padLeft(
          scan.totalTokens.toLocaleString("en-US"),
          14,
        )} ${padLeft(`$${scan.totalCostUsd.toFixed(2)}`, 12)}`,
      );
      if (scan.totalReasoningTokens > 0) {
        const sharePct =
          scan.totalCostUsd > 0
            ? ((scan.totalReasoningCostUsd / scan.totalCostUsd) * 100).toFixed(1)
            : "0.0";
        console.log(
          `${padRight("  └─ Reasoning / Thoughts", 28)} ${padLeft("", 6)} ${padLeft(
            scan.totalReasoningTokens.toLocaleString("en-US"),
            14,
          )} ${padLeft(`$${scan.totalReasoningCostUsd.toFixed(2)}`, 12)}  (${sharePct}% of total spend)`,
        );
      }
    }
    for (const w of scan.warnings) console.log(`\nNote: ${w}`);
    const orphanMinutes = numFlag(flags, "orphan-minutes", 45);
    const staleOrphans = inspectWorktrees({ orphanMinutes }).filter((wt) => wt.state === "stale_orphan");
    if (staleOrphans.length > 0) {
      console.log(
        `\nWarning: ${staleOrphans.length} stale/orphan worktree(s) still on disk (>= ${orphanMinutes}m idle). Run "promptbill worktree status" before billing.`,
      );
    }
    console.log(`\nTip: Run \`promptbill ui${isDemo ? " --demo" : ""}\` to build & download a client PDF invoice.\n`);
    return;
  }

  if (command === "worktree") {
    const sub = positionals[0] || "status";
    if (sub === "record") {
      const targetDir = positionals[1] || strFlag(flags, "dir") || process.cwd();
      const rec = recordWorktreeMapping(targetDir);
      if (!rec) {
        console.error(`No Git repository found at or above "${path.resolve(targetDir)}".`);
        process.exitCode = 1;
        return;
      }
      if (flags.json) {
        console.log(JSON.stringify(rec, null, 2));
      } else {
        console.log(
          `Recorded worktree mapping: ${rec.normalizedCwd} -> ${rec.repoName}${rec.branch ? ` (${rec.branch})` : ""}`,
        );
      }
      return;
    }
    if (sub === "status") {
      const orphanMinutes = numFlag(flags, "orphan-minutes", 45);
      const entries = inspectWorktrees({ orphanMinutes });
      if (flags.json) {
        console.log(JSON.stringify(entries, null, 2));
        return;
      }
      if (entries.length === 0) {
        console.log("No recorded worktree mappings. Run `promptbill worktree install-hook` inside a Git repo.");
        return;
      }
      console.log(
        `${padRight("STATE", 15)} ${padRight("REPO", 24)} ${padLeft("IDLE(m)", 8)}  PATH`,
      );
      console.log("-".repeat(86));
      for (const e of entries) {
        console.log(
          `${padRight(e.state, 15)} ${padRight(e.repoName, 24)} ${padLeft(String(e.idleMinutes), 8)}  ${e.normalizedCwd}`,
        );
      }
      return;
    }
    if (sub === "install-hook") {
      const targetDir = positionals[1] || strFlag(flags, "dir") || process.cwd();
      const res = installWorktreeHook(targetDir);
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
      } else if (res.alreadyPresent) {
        console.log(`PromptBill post-checkout hook already installed at ${res.hookPath}`);
      } else {
        console.log(`Installed PromptBill post-checkout hook at ${res.hookPath}`);
      }
      return;
    }
    if (sub === "prune") {
      const days = numFlag(flags, "days", 30);
      const prunedOnly = !Boolean(flags.all);
      const res = pruneWorktreeMappings({ olderThanDays: days, prunedOnly });
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          `Pruned ${res.removed} worktree mapping(s) (${res.kept} kept; olderThanDays=${days}, prunedOnly=${prunedOnly}).`,
        );
      }
      return;
    }
    console.error(`Unknown worktree subcommand "${sub}". Use record, status, install-hook, or prune.`);
    process.exitCode = 1;
    return;
  }

  if (command === "ui") {
    const port = numFlag(flags, "port", 4319);
    const { url } = await startUiServer({ port, demo });
    console.log(`PromptBill Studio running at ${url}${demo ? " (demo mode)" : ""}`);
    console.log("Press Ctrl+C to stop.");
    return;
  }

  if (command === "mcp") {
    startMcpStdioServer();
    return;
  }

  if (command === "merge") {
    if (positionals.length < 1) {
      console.error("Usage: promptbill merge <scan1.json> <scan2.json> [...] [--out merged.json] [--repos r1,r2]");
      process.exitCode = 1;
      return;
    }
    const scans: ScanResult[] = positionals.map((p) => {
      const parsed = JSON.parse(fs.readFileSync(path.resolve(p), "utf8")) as ScanResult;
      if (!parsed || !Array.isArray(parsed.records)) {
        throw new Error(`Invalid PromptBill scan JSON: ${p}`);
      }
      return parsed;
    });
    const repoArg = strFlag(flags, "repos") || strFlag(flags, "repo");
    const merged = mergeScanResults(scans, {
      fromDate: strFlag(flags, "from"),
      toDate: strFlag(flags, "to"),
      repoFilter: repoArg ? repoArg.split(",") : undefined,
    });
    const outFile = strFlag(flags, "out");
    if (outFile) {
      fs.writeFileSync(path.resolve(outFile), JSON.stringify(merged, null, 2), "utf8");
      console.log(
        `Merged ${positionals.length} scan file(s) -> ${path.resolve(outFile)} (${merged.repos.length} repo(s), ${merged.totalRequests} requests, $${merged.totalCostUsd.toFixed(2)} USD)`,
      );
    } else {
      console.log(JSON.stringify(merged, null, 2));
    }
    return;
  }

  if (command === "invoice") {
    const lic = getLocalLicenseState();
    const fromScanPath = strFlag(flags, "from-scan");
    const scan: ScanResult = fromScanPath
      ? (JSON.parse(fs.readFileSync(path.resolve(fromScanPath), "utf8")) as ScanResult)
      : scanUsage({
          demo,
          days: numFlag(flags, "days", 0) || undefined,
          fromDate: strFlag(flags, "from"),
          toDate: strFlag(flags, "to"),
        });

    const clientName = strFlag(flags, "client") || (demo ? "Acme FinTech Pty Ltd" : "Client");
    const repoArg = strFlag(flags, "repos") || strFlag(flags, "repo");
    const currencyRaw = (strFlag(flags, "currency") || "USD").toUpperCase();
    const currency = (["USD", "AUD", "EUR", "GBP"].includes(currencyRaw)
      ? currencyRaw
      : "USD") as "USD" | "AUD" | "EUR" | "GBP";

    const doc = buildInvoiceDocument({
      scan,
      invoiceNumber: strFlag(flags, "number"),
      currency,
      exchangeRate: numFlag(flags, "fx", 1),
      seller: {
        ...loadSellerProfile(),
        ...(strFlag(flags, "seller") ? { name: strFlag(flags, "seller")! } : {}),
      },
      client: {
        name: clientName,
        email: strFlag(flags, "client-email"),
      },
      repos: repoArg ? repoArg.split(",") : undefined,
      laborHours: numFlag(flags, "hours", 0),
      laborRate: numFlag(flags, "rate", 0),
      markupPercent: numFlag(flags, "markup", 0),
      taxPercent: numFlag(flags, "tax", 0),
      notes: strFlag(flags, "notes"),
      includeAuditAppendix: Boolean(flags.audit),
      isPro: lic.active,
    });

    const pdf = generateInvoicePdf(doc);
    const outPath = path.resolve(strFlag(flags, "out") || `${doc.invoiceNumber}.pdf`);
    fs.writeFileSync(outPath, pdf);
    console.log(
      `Generated ${outPath} (${pdf.length} bytes) — Invoice ${doc.invoiceNumber} | Total: ${doc.currency} ${doc.total.toFixed(2)} [${lic.tier.toUpperCase()}]`,
    );
    if (!lic.active && flags.audit) {
      console.log("Note: Sanitized AI Audit Appendix & watermark removal require PromptBill Pro ($19 one-time).");
    }
    return;
  }

  if (command === "export") {
    const lic = getLocalLicenseState();
    const format = (strFlag(flags, "format") || "csv").toLowerCase();
    const repoArg = strFlag(flags, "repos") || strFlag(flags, "repo");
    const fromScanPath = strFlag(flags, "from-scan");
    const scan: ScanResult = fromScanPath
      ? (JSON.parse(fs.readFileSync(path.resolve(fromScanPath), "utf8")) as ScanResult)
      : scanUsage({
          demo,
          days: numFlag(flags, "days", 0) || undefined,
          repoFilter: repoArg ? repoArg.split(",") : undefined,
        });

    let output: string;
    if (format === "json") {
      output = JSON.stringify(scan, null, 2);
    } else if (format === "csv") {
      output = exportRepoSummaryCsv(scan);
    } else if (format === "xero" || format === "quickbooks") {
      if (!lic.active) {
        const { checkoutUrl } = getPolarConfig();
        console.error(
          `Error: "${format}" accounting export is a PromptBill Pro feature ($19 one-time). Unlock at ${checkoutUrl}`,
        );
        process.exitCode = 1;
        return;
      }
      const doc = buildInvoiceDocument({
        scan,
        seller: loadSellerProfile(),
        client: { name: strFlag(flags, "client") || "Client" },
        repos: repoArg ? repoArg.split(",") : undefined,
        laborHours: numFlag(flags, "hours", 0),
        laborRate: numFlag(flags, "rate", 0),
        markupPercent: numFlag(flags, "markup", 0),
        taxPercent: numFlag(flags, "tax", 0),
        isPro: true,
      });
      output = format === "xero" ? exportXeroInvoiceCsv(doc) : exportQuickBooksInvoiceCsv(doc);
    } else {
      console.error(`Unknown format "${format}". Use csv, xero, quickbooks, or json.`);
      process.exitCode = 1;
      return;
    }

    const outFile = strFlag(flags, "out");
    if (outFile) {
      fs.writeFileSync(path.resolve(outFile), output, "utf8");
      console.log(`Exported ${format.toUpperCase()} to ${path.resolve(outFile)}`);
    } else {
      process.stdout.write(output);
    }
    return;
  }

  if (command === "import") {
    const fileArg = positionals[0];
    if (!fileArg) {
      console.error("Usage: promptbill import <usage.csv> [--project <name>]");
      process.exitCode = 1;
      return;
    }
    const full = path.resolve(fileArg);
    const csvText = fs.readFileSync(full, "utf8");
    const project = strFlag(flags, "project") || path.basename(full, path.extname(full));
    const { provider, records } = parseUsageCsv(csvText, project);
    const saved = saveImportedRecords(records);
    console.log(
      `Imported ${records.length} record(s) from ${provider} (${saved.added} new, ${saved.total} total stored).`,
    );
    return;
  }

  if (command === "clients") {
    const sub = positionals[0] || "list";
    const lic = getLocalLicenseState();
    if (sub === "list") {
      const clients = loadClients();
      if (clients.length === 0) {
        console.log("No saved client profiles. Add one with: promptbill clients add --id acme --name \"Acme Corp\" --repos \"repo1,repo2\"");
      } else {
        console.log(JSON.stringify(clients, null, 2));
      }
      return;
    }
    if (sub === "add") {
      const id = strFlag(flags, "id") || strFlag(flags, "name")?.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const name = strFlag(flags, "name");
      if (!id || !name) {
        console.error('Usage: promptbill clients add --id acme --name "Acme Corp" --repos "api,web"');
        process.exitCode = 1;
        return;
      }
      const repos = (strFlag(flags, "repos") || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = saveClient(
        {
          id,
          name,
          company: strFlag(flags, "company"),
          email: strFlag(flags, "email"),
          repos,
          defaultMarkupPercent: numFlag(flags, "markup", 15),
          defaultTaxPercent: numFlag(flags, "tax", 0),
          defaultCurrency: "USD",
          hourlyRate: numFlag(flags, "rate", 0) || undefined,
        },
        lic.active,
      );
      console.log(`Saved client "${name}" (${updated.length} profile(s) total).`);
      return;
    }
    if (sub === "remove") {
      const id = positionals[1] || strFlag(flags, "id");
      if (!id) {
        console.error("Usage: promptbill clients remove <id>");
        process.exitCode = 1;
        return;
      }
      console.log(removeClient(id) ? `Removed client "${id}".` : `Client "${id}" not found.`);
      return;
    }
  }

  if (command === "seller") {
    const cur = loadSellerProfile();
    const updated = saveSellerProfile({
      name: strFlag(flags, "name") ?? cur.name,
      email: strFlag(flags, "email") ?? cur.email,
      taxId: strFlag(flags, "tax-id") ?? cur.taxId,
      address: strFlag(flags, "address") ?? cur.address,
      paymentDetails: strFlag(flags, "payment") ?? cur.paymentDetails,
    });
    console.log("Updated seller profile:", JSON.stringify(updated, null, 2));
    return;
  }

  if (command === "activate") {
    const key = positionals[0];
    if (!key) {
      console.error("Usage: promptbill activate <POLAR_LICENSE_KEY>");
      process.exitCode = 1;
      return;
    }
    const state = await activatePolarLicense(key);
    console.log(`Activated! Tier: ${state.tier.toUpperCase()} (${state.key})`);
    return;
  }

  if (command === "deactivate") {
    const res = await deactivatePolarLicense();
    console.log(res.message);
    return;
  }

  if (command === "status") {
    const state = await validatePolarLicense();
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
