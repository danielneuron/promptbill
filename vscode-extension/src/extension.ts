import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import * as vscode from "vscode";
import {
  activatePolarLicense,
  buildInvoiceDocument,
  exportQuickBooksInvoiceCsv,
  exportRepoSummaryCsv,
  exportXeroInvoiceCsv,
  generateInvoicePdf,
  getLocalLicenseState,
  getPolarConfig,
  parseUsageCsv,
  resolveRepoFromCwd,
  saveImportedRecords,
  scanUsage,
  startUiServer,
  type RepoSummary,
  type ScanResult,
} from "../../src/index.js";

function formatUsd(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

class PromptBillTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    options?: {
      description?: string;
      tooltip?: string;
      iconId?: string;
      command?: vscode.Command;
      children?: PromptBillTreeItem[];
    },
  ) {
    super(label, collapsibleState);
    if (options?.description) this.description = options.description;
    if (options?.tooltip) this.tooltip = options.tooltip;
    if (options?.iconId) this.iconPath = new vscode.ThemeIcon(options.iconId);
    if (options?.command) this.command = options.command;
    this.children = options?.children;
  }
  readonly children?: PromptBillTreeItem[];
}

class PromptBillTreeProvider implements vscode.TreeDataProvider<PromptBillTreeItem> {
  private readonly emitter = new vscode.EventEmitter<PromptBillTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  private lastScan: ScanResult | null = null;
  private activeRepoName: string | null = null;

  update(scan: ScanResult, activeRepoName: string | null): void {
    this.lastScan = scan;
    this.activeRepoName = activeRepoName;
    this.emitter.fire();
  }

  getTreeItem(element: PromptBillTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: PromptBillTreeItem): PromptBillTreeItem[] {
    if (element) return element.children ?? [];
    const scan = this.lastScan;
    const license = getLocalLicenseState();

    const items: PromptBillTreeItem[] = [];

    // Summary & Actions section
    const actionChildren: PromptBillTreeItem[] = [
      new PromptBillTreeItem("Open Interactive Invoice Studio", vscode.TreeItemCollapsibleState.None, {
        iconId: "browser",
        description: scan && scan.totalRequests > 0 ? "local UI" : "demo ready",
        command: { command: "promptbill.openStudio", title: "Open Studio" },
      }),
      new PromptBillTreeItem("Export Client Invoice PDF", vscode.TreeItemCollapsibleState.None, {
        iconId: "file-pdf",
        description: license.active ? "Pro clean" : "Free preview",
        command: { command: "promptbill.exportPdf", title: "Export PDF" },
      }),
      new PromptBillTreeItem("Export CSV (Repo / Xero / QuickBooks)", vscode.TreeItemCollapsibleState.None, {
        iconId: "table",
        command: { command: "promptbill.exportCsv", title: "Export CSV" },
      }),
      new PromptBillTreeItem("Import Usage CSV (Cursor / OpenRouter)", vscode.TreeItemCollapsibleState.None, {
        iconId: "cloud-download",
        command: { command: "promptbill.importCsv", title: "Import CSV" },
      }),
      license.active
        ? new PromptBillTreeItem("PromptBill Pro Active", vscode.TreeItemCollapsibleState.None, {
            iconId: "verified-filled",
            description: license.customerEmail || "Unlocked",
            tooltip: license.statusMessage,
          })
        : new PromptBillTreeItem("Upgrade to PromptBill Pro ($19)", vscode.TreeItemCollapsibleState.None, {
            iconId: "sparkle",
            description: "One-time",
            tooltip: "Remove PDF watermark + unlock Page 2 Audit Appendix, Xero & QuickBooks CSV",
            command: { command: "promptbill.upgradePro", title: "Upgrade to Pro" },
          }),
    ];

    if (!license.active) {
      actionChildren.push(
        new PromptBillTreeItem("Activate Pro License Key", vscode.TreeItemCollapsibleState.None, {
          iconId: "key",
          command: { command: "promptbill.activateLicense", title: "Activate License" },
        }),
      );
    }

    items.push(
      new PromptBillTreeItem("Billing Actions", vscode.TreeItemCollapsibleState.Expanded, {
        iconId: "credit-card",
        description: scan ? formatUsd(scan.totalCostUsd) : "$0.00",
        children: actionChildren,
      }),
    );

    // Repositories section
    const repoChildren: PromptBillTreeItem[] = [];
    if (!scan || scan.repos.length === 0) {
      repoChildren.push(
        new PromptBillTreeItem("No local AI logs found yet", vscode.TreeItemCollapsibleState.None, {
          iconId: "info",
          description: "Click to try Demo",
          tooltip: "Scans Claude Code, Codex CLI, Gemini CLI, Cline, Roo Code & imported CSVs.",
          command: { command: "promptbill.openStudio", title: "Try Demo Mode" },
        }),
      );
    } else {
      for (const repo of scan.repos) {
        const isCurrent =
          this.activeRepoName &&
          repo.repoName.toLowerCase() === this.activeRepoName.toLowerCase();
        repoChildren.push(
          new PromptBillTreeItem(
            isCurrent ? `${repo.repoName} (workspace)` : repo.repoName,
            vscode.TreeItemCollapsibleState.None,
            {
              iconId: isCurrent ? "repo-force-push" : "repo",
              description: `${formatUsd(repo.costUsd)} · ${formatTokens(repo.totalTokens)} tok`,
              tooltip: `${repo.repoName}\nSpend: ${formatUsd(repo.costUsd)}\nTokens: ${repo.totalTokens.toLocaleString()}\nSessions: ${repo.sessions}\nTools: ${repo.providers.join(", ")}\nModels: ${repo.models.join(", ")}\nClick to generate a client PDF invoice for this repo.`,
              command: {
                command: "promptbill.exportPdf",
                title: "Export Repo Invoice PDF",
                arguments: [repo.repoName],
              },
            },
          ),
        );
      }
    }

    items.push(
      new PromptBillTreeItem("Repositories", vscode.TreeItemCollapsibleState.Expanded, {
        iconId: "source-control",
        description: scan ? `${scan.repos.length}` : "0",
        children: repoChildren,
      }),
    );

    // Models section
    if (scan && scan.models.length > 0) {
      const modelChildren = scan.models.slice(0, 8).map(
        (m) =>
          new PromptBillTreeItem(m.model, vscode.TreeItemCollapsibleState.None, {
            iconId: "sparkle-filled",
            description: `${formatUsd(m.costUsd)} · ${formatTokens(m.totalTokens)} tok`,
          }),
      );
      items.push(
        new PromptBillTreeItem("Models", vscode.TreeItemCollapsibleState.Collapsed, {
          iconId: "graph",
          description: `${scan.models.length}`,
          children: modelChildren,
        }),
      );
    }

    return items;
  }
}

let activeServer: { server: http.Server; url: string; demo: boolean } | null = null;
let refreshInterval: ReturnType<typeof setInterval> | null = null;

function getConfigNumber(key: string, fallback: number): number {
  const v = vscode.workspace.getConfiguration("promptbill").get<number>(key);
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function getConfigCurrency(): "USD" | "AUD" | "EUR" | "GBP" {
  const v = vscode.workspace.getConfiguration("promptbill").get<string>("defaultCurrency");
  if (v === "AUD" || v === "EUR" || v === "GBP") return v;
  return "USD";
}

function detectWorkspaceRepoName(): string | null {
  const firstFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!firstFolder) return null;
  try {
    return resolveRepoFromCwd(firstFolder).repoName;
  } catch {
    return path.basename(firstFolder);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  statusBar.command = "promptbill.openMenu";
  context.subscriptions.push(statusBar);

  const treeProvider = new PromptBillTreeProvider();
  context.subscriptions.push(vscode.window.registerTreeDataProvider("promptbill.overview", treeProvider));

  let cachedScan: ScanResult = scanUsage({ days: getConfigNumber("scanDays", 30) });

  const refreshScan = (showToast = false): ScanResult => {
    const days = getConfigNumber("scanDays", 30);
    cachedScan = scanUsage({ days });
    const workspaceRepo = detectWorkspaceRepoName();
    treeProvider.update(cachedScan, workspaceRepo);

    const matchedRepo: RepoSummary | undefined = workspaceRepo
      ? cachedScan.repos.find((r) => r.repoName.toLowerCase() === workspaceRepo.toLowerCase())
      : undefined;

    if (matchedRepo) {
      statusBar.text = `$(credit-card) ${matchedRepo.repoName}: ${formatUsd(matchedRepo.costUsd)}`;
      statusBar.tooltip = `PromptBill (${days}d): ${matchedRepo.repoName} ${formatUsd(matchedRepo.costUsd)} | All repos: ${formatUsd(cachedScan.totalCostUsd)} (${formatTokens(cachedScan.totalTokens)} tokens). Click for billing actions.`;
    } else if (cachedScan.totalCostUsd > 0) {
      statusBar.text = `$(credit-card) AI ${days}d: ${formatUsd(cachedScan.totalCostUsd)}`;
      statusBar.tooltip = `PromptBill (${days}d): ${cachedScan.repos.length} repo(s), ${formatTokens(cachedScan.totalTokens)} tokens. Click to open Invoice Studio or export PDF.`;
    } else {
      statusBar.text = "$(credit-card) PromptBill";
      statusBar.tooltip =
        "PromptBill — Click to scan local AI coding logs (Claude Code, Codex, Gemini, Cline, Roo Code) or preview Demo Invoice Studio.";
    }
    statusBar.show();

    if (showToast) {
      vscode.window.showInformationMessage(
        `PromptBill scanned ${cachedScan.repos.length} repo(s) (${formatUsd(cachedScan.totalCostUsd)} over last ${days}d).`,
      );
    }
    return cachedScan;
  };

  refreshScan(false);
  refreshInterval = setInterval(() => {
    try {
      refreshScan(false);
    } catch {
      // ignore background scan errors
    }
  }, 5 * 60 * 1000);

  context.subscriptions.push(
    vscode.commands.registerCommand("promptbill.refresh", () => refreshScan(true)),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("promptbill.openMenu", async () => {
      const license = getLocalLicenseState();
      const picks: Array<vscode.QuickPickItem & { cmd: string }> = [
        {
          label: "$(browser) Open Interactive Invoice Studio",
          description: cachedScan.totalRequests > 0 ? "Live local logs" : "Demo data ready",
          cmd: "promptbill.openStudio",
        },
        {
          label: "$(file-pdf) Export Client Invoice PDF",
          description: license.active ? "Unwatermarked Pro PDF + Audit" : "Free watermarked preview",
          cmd: "promptbill.exportPdf",
        },
        {
          label: "$(table) Export CSV (Repo / Xero / QuickBooks)",
          description: "Accounting & spreadsheet exports",
          cmd: "promptbill.exportCsv",
        },
        {
          label: "$(cloud-download) Import Usage CSV",
          description: "Cursor, Anthropic, OpenAI, OpenRouter",
          cmd: "promptbill.importCsv",
        },
        {
          label: "$(sync) Refresh Local Usage Scan",
          description: `${cachedScan.repos.length} repo(s) · ${formatUsd(cachedScan.totalCostUsd)}`,
          cmd: "promptbill.refresh",
        },
      ];
      if (!license.active) {
        picks.push(
          {
            label: "$(sparkle) Unlock PromptBill Pro ($19 one-time)",
            description: "Clean PDFs, Audit Appendix, Xero & QuickBooks CSV",
            cmd: "promptbill.upgradePro",
          },
          {
            label: "$(key) Activate Pro License Key",
            description: "Enter your PBILL-... key",
            cmd: "promptbill.activateLicense",
          },
        );
      }
      const picked = await vscode.window.showQuickPick(picks, {
        placeHolder: "PromptBill — Local-First AI Cost Attribution & Client Billing",
      });
      if (picked) {
        await vscode.commands.executeCommand(picked.cmd);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("promptbill.openStudio", async () => {
      const scan = refreshScan(false);
      const useDemo = scan.totalRequests === 0;
      if (!activeServer || activeServer.demo !== useDemo) {
        if (activeServer) {
          activeServer.server.close();
          activeServer = null;
        }
        const started = await startUiServer({ port: 0, demo: useDemo });
        activeServer = { server: started.server, url: started.url, demo: useDemo };
      }
      await vscode.env.openExternal(vscode.Uri.parse(activeServer.url));
      if (useDemo) {
        vscode.window.showInformationMessage(
          "No local AI coding logs detected yet — opened PromptBill Studio in Demo Mode so you can preview invoices right away.",
        );
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("promptbill.exportPdf", async (preselectedRepo?: string) => {
      let scan = refreshScan(false);
      let useDemo = false;
      if (scan.repos.length === 0) {
        const choice = await vscode.window.showInformationMessage(
          "No local AI usage logs found yet. Generate a sample invoice using Demo Data?",
          "Use Demo Data",
          "Cancel",
        );
        if (choice !== "Use Demo Data") return;
        scan = scanUsage({ demo: true });
        useDemo = true;
      }

      let selectedRepos: string[];
      if (preselectedRepo && scan.repos.some((r) => r.repoName === preselectedRepo)) {
        selectedRepos = [preselectedRepo];
      } else {
        const pickedRepos = await vscode.window.showQuickPick(
          scan.repos.map((r) => ({
            label: r.repoName,
            description: `${formatUsd(r.costUsd)} · ${formatTokens(r.totalTokens)} tokens`,
            picked: true,
          })),
          { canPickMany: true, placeHolder: "Select Git repositories to include on client invoice" },
        );
        if (!pickedRepos || pickedRepos.length === 0) return;
        selectedRepos = pickedRepos.map((p) => p.label);
      }

      const clientName = await vscode.window.showInputBox({
        prompt: "Client or company name for the invoice",
        value: useDemo ? "Acme FinTech Pty Ltd" : "",
        placeHolder: "e.g., Acme FinTech Pty Ltd",
      });
      if (!clientName) return;

      const laborInput = await vscode.window.showInputBox({
        prompt: "Optional engineering hours & hourly rate (format: hours@rate, or leave blank for AI pass-through only)",
        placeHolder: "e.g., 10@135 or leave empty",
      });
      let laborHours = 0;
      let laborRate = 0;
      if (laborInput && laborInput.includes("@")) {
        const [h, r] = laborInput.split("@").map((s) => Number(s.trim()));
        if (Number.isFinite(h) && h > 0 && Number.isFinite(r) && r > 0) {
          laborHours = h;
          laborRate = r;
        }
      }

      const license = getLocalLicenseState();
      const doc = buildInvoiceDocument({
        scan,
        seller: { name: os.userInfo().username || "Independent Engineer" },
        client: { name: clientName },
        repos: selectedRepos,
        laborHours,
        laborRate,
        markupPercent: getConfigNumber("defaultMarkupPercent", 15),
        taxPercent: getConfigNumber("defaultTaxPercent", 10),
        currency: getConfigCurrency(),
        includeAuditAppendix: license.active,
        isPro: license.active,
      });

      const defaultFile = path.join(
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir(),
        `promptbill-${doc.invoiceNumber.toLowerCase()}.pdf`,
      );
      const saveUri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultFile),
        filters: { "PDF Invoice": ["pdf"] },
      });
      if (!saveUri) return;

      const pdfBytes = generateInvoicePdf(doc);
      fs.writeFileSync(saveUri.fsPath, pdfBytes);

      if (license.active) {
        vscode.window.showInformationMessage(
          `Saved clean Pro PDF invoice (${formatUsd(doc.total)}) to ${path.basename(saveUri.fsPath)}.`,
        );
      } else {
        const action = await vscode.window.showInformationMessage(
          `Saved Free watermarked PDF preview (${formatUsd(doc.total)}). Upgrade to Pro ($19 one-time) for clean branded PDFs + Page 2 AI Audit Appendix.`,
          "Get PromptBill Pro ($19)",
          "Activate Key",
        );
        if (action === "Get PromptBill Pro ($19)") {
          await vscode.commands.executeCommand("promptbill.upgradePro");
        } else if (action === "Activate Key") {
          await vscode.commands.executeCommand("promptbill.activateLicense");
        }
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("promptbill.exportCsv", async () => {
      const license = getLocalLicenseState();
      const picked = await vscode.window.showQuickPick(
        [
          { label: "Repo Summary CSV (Free)", format: "csv" as const },
          {
            label: `Xero Invoice CSV ${license.active ? "(Pro ✓)" : "(Pro — $19 one-time)"}`,
            format: "xero" as const,
          },
          {
            label: `QuickBooks Online Invoice CSV ${license.active ? "(Pro ✓)" : "(Pro — $19 one-time)"}`,
            format: "quickbooks" as const,
          },
        ],
        { placeHolder: "Choose CSV export format" },
      );
      if (!picked) return;

      if ((picked.format === "xero" || picked.format === "quickbooks") && !license.active) {
        const action = await vscode.window.showInformationMessage(
          "Xero and QuickBooks Online invoice CSV exports require PromptBill Pro ($19 one-time).",
          "Get PromptBill Pro ($19)",
          "Activate License Key",
        );
        if (action === "Get PromptBill Pro ($19)") {
          await vscode.commands.executeCommand("promptbill.upgradePro");
        } else if (action === "Activate License Key") {
          await vscode.commands.executeCommand("promptbill.activateLicense");
        }
        return;
      }

      let scan = refreshScan(false);
      if (scan.repos.length === 0) scan = scanUsage({ demo: true });

      let csvText: string;
      if (picked.format === "csv") {
        csvText = exportRepoSummaryCsv(scan);
      } else {
        const clientName =
          (await vscode.window.showInputBox({
            prompt: "Client name for accounting CSV export",
            value: "Client",
          })) || "Client";
        const doc = buildInvoiceDocument({
          scan,
          seller: { name: os.userInfo().username || "Independent Engineer" },
          client: { name: clientName },
          repos: scan.repos.map((r) => r.repoName),
          markupPercent: getConfigNumber("defaultMarkupPercent", 15),
          taxPercent: getConfigNumber("defaultTaxPercent", 10),
          currency: getConfigCurrency(),
          isPro: true,
        });
        csvText =
          picked.format === "xero" ? exportXeroInvoiceCsv(doc) : exportQuickBooksInvoiceCsv(doc);
      }

      const saveUri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(
          path.join(
            vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir(),
            `promptbill-${picked.format}.csv`,
          ),
        ),
        filters: { "CSV File": ["csv"] },
      });
      if (!saveUri) return;
      fs.writeFileSync(saveUri.fsPath, csvText, "utf8");
      vscode.window.showInformationMessage(`Exported ${picked.label} to ${path.basename(saveUri.fsPath)}.`);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("promptbill.importCsv", async () => {
      const files = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { "Usage CSV": ["csv"] },
        openLabel: "Import AI Usage CSV",
      });
      if (!files || files.length === 0) return;
      const defaultProject = detectWorkspaceRepoName() || "imported-client";
      const project = await vscode.window.showInputBox({
        prompt: "Fallback Git repo / project name for rows without a project column",
        value: defaultProject,
      });
      if (!project) return;
      const raw = fs.readFileSync(files[0].fsPath, "utf8");
      const parsed = parseUsageCsv(raw, project);
      if (parsed.records.length === 0) {
        vscode.window.showWarningMessage("No valid usage rows found in that CSV file.");
        return;
      }
      saveImportedRecords(parsed.records);
      refreshScan(false);
      vscode.window.showInformationMessage(
        `Imported ${parsed.records.length} record(s) (${parsed.provider}) into PromptBill.`,
      );
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("promptbill.activateLicense", async () => {
      const key = await vscode.window.showInputBox({
        prompt: "Enter your PromptBill Pro license key from Polar.sh (starts with PBILL-)",
        placeHolder: "PBILL-XXXX-XXXX-XXXX",
        ignoreFocusOut: true,
      });
      if (!key || !key.trim()) return;
      try {
        const state = await activatePolarLicense(key.trim());
        refreshScan(false);
        vscode.window.showInformationMessage(
          `PromptBill Pro activated! ${state.customerEmail ? `(${state.customerEmail})` : ""}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`Activation failed: ${msg}`);
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("promptbill.upgradePro", async () => {
      const { checkoutUrl } = getPolarConfig();
      await vscode.env.openExternal(vscode.Uri.parse(checkoutUrl));
    }),
  );
}

export function deactivate(): void {
  if (refreshInterval) {
    clearInterval(refreshInterval);
    refreshInterval = null;
  }
  if (activeServer) {
    activeServer.server.close();
    activeServer = null;
  }
}
