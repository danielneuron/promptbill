import { getSanitizedCommitHint } from "../git/repo-mapper.js";
import type {
  InvoiceAuditEntry,
  InvoiceDocument,
  InvoiceLineItem,
  ScanResult,
  SellerProfile,
} from "../types.js";

export interface BuildInvoiceInput {
  scan: ScanResult;
  invoiceNumber?: string;
  issueDate?: string;
  dueDays?: number;
  currency?: "USD" | "AUD" | "EUR" | "GBP";
  exchangeRate?: number;
  seller: SellerProfile;
  client: {
    name: string;
    company?: string;
    email?: string;
    address?: string;
  };
  repos?: string[];
  laborHours?: number;
  laborRate?: number;
  laborDescription?: string;
  markupPercent?: number;
  taxLabel?: string;
  taxPercent?: number;
  notes?: string;
  includeAuditAppendix?: boolean;
  isPro: boolean;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatTokensCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M tok`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k tok`;
  return `${n} tok`;
}

export function buildInvoiceDocument(input: BuildInvoiceInput): InvoiceDocument {
  const issueDate = input.issueDate || new Date().toISOString().slice(0, 10);
  const dueDays = input.dueDays ?? 14;
  const dueObj = new Date(Date.parse(`${issueDate}T00:00:00Z`) + dueDays * 86_400_000);
  const dueDate = dueObj.toISOString().slice(0, 10);
  const invoiceNumber =
    input.invoiceNumber || `PB-${issueDate.replace(/-/g, "")}-${Math.floor(100 + Math.random() * 900)}`;

  const currency = input.currency || "USD";
  const exchangeRate = input.exchangeRate && input.exchangeRate > 0 ? input.exchangeRate : 1;

  const repoFilter = input.repos?.length
    ? new Set(input.repos.map((r) => r.trim().toLowerCase()).filter(Boolean))
    : null;

  const selectedRepos = repoFilter
    ? input.scan.repos.filter((r) => repoFilter.has(r.repoName.toLowerCase()))
    : input.scan.repos;

  const selectedRecords = repoFilter
    ? input.scan.records.filter((r) => repoFilter.has(r.repoName.toLowerCase()))
    : input.scan.records;

  const lineItems: InvoiceLineItem[] = [];

  // Optional engineering labor line item
  const laborHours = Math.max(0, input.laborHours || 0);
  const laborRate = Math.max(0, input.laborRate || 0);
  if (laborHours > 0 && laborRate > 0) {
    lineItems.push({
      description: input.laborDescription || "Software Engineering & Architecture",
      detail: `Engineering delivery (${laborHours} hrs @ ${currency} ${laborRate.toFixed(2)}/hr)`,
      quantity: `${laborHours} hrs`,
      unitPrice: round2(laborRate),
      amount: round2(laborHours * laborRate),
      category: "labor",
    });
  }

  // AI Compute line items (one per repository)
  let aiBaseTotal = 0;
  for (const repo of selectedRepos) {
    const converted = round2(repo.costUsd * exchangeRate);
    aiBaseTotal += converted;
    const modelList = repo.models.slice(0, 3).join(", ");
    const reasoningTag =
      repo.reasoningTokens > 0 ? ` | Reasoning: ${formatTokensCompact(repo.reasoningTokens)}` : "";
    lineItems.push({
      description: `AI Compute Pass-Through — ${repo.repoName}`,
      detail: `${repo.sessions} sessions | ${formatTokensCompact(repo.totalTokens)}${reasoningTag} | Models: ${modelList}`,
      quantity: formatTokensCompact(repo.totalTokens),
      unitPrice: converted,
      amount: converted,
      category: "ai-compute",
    });
  }

  const markupPercent = Math.max(0, input.markupPercent || 0);
  const markupAmount = round2((aiBaseTotal * markupPercent) / 100);
  if (markupAmount > 0) {
    lineItems.push({
      description: `AI Tooling & Infrastructure Overhead (${markupPercent}%)`,
      detail: `Pass-through handling on ${currency} ${aiBaseTotal.toFixed(2)} AI compute`,
      quantity: `${markupPercent}%`,
      unitPrice: aiBaseTotal,
      amount: markupAmount,
      category: "markup",
    });
  }

  const subtotal = round2(lineItems.reduce((acc, item) => acc + item.amount, 0));
  const taxPercent = Math.max(0, input.taxPercent || 0);
  const taxAmount = round2((subtotal * taxPercent) / 100);
  const total = round2(subtotal + taxAmount);

  const allDates = selectedRecords.map((r) => r.date).sort();
  const periodLabel =
    allDates.length > 0
      ? `${allDates[0]} to ${allDates[allDates.length - 1]}`
      : input.scan.fromDate && input.scan.toDate
        ? `${input.scan.fromDate} to ${input.scan.toDate}`
        : issueDate;

  // Build sanitized audit appendix (date + repo + model rollup, optional sanitized git commit hints)
  const auditMap = new Map<string, InvoiceAuditEntry & { repoRoot?: string }>();
  for (const rec of selectedRecords) {
    const key = `${rec.date}|${rec.repoName}|${rec.model}`;
    const tokens =
      rec.inputTokens + rec.outputTokens + rec.cacheWriteTokens + rec.cacheReadTokens;
    const existing = auditMap.get(key);
    if (!existing) {
      auditMap.set(key, {
        date: rec.date,
        repo: rec.repoName,
        model: rec.model,
        tokens,
        costUsd: rec.costUsd,
        repoRoot: rec.repoRoot,
      });
    } else {
      existing.tokens += tokens;
      existing.costUsd += rec.costUsd;
    }
  }

  const includeAuditAppendix = Boolean(input.includeAuditAppendix) && input.isPro;
  const auditEntries: InvoiceAuditEntry[] = includeAuditAppendix
    ? Array.from(auditMap.values())
        .sort((a, b) => a.date.localeCompare(b.date) || a.repo.localeCompare(b.repo))
        .map(({ repoRoot, ...entry }) => ({
          ...entry,
          costUsd: round2(entry.costUsd),
          commitHint: getSanitizedCommitHint(repoRoot, entry.date),
        }))
    : [];

  return {
    invoiceNumber,
    issueDate,
    dueDate,
    currency,
    exchangeRate,
    seller: input.seller,
    client: input.client,
    periodLabel,
    lineItems,
    subtotal,
    markupPercent,
    markupAmount,
    taxLabel: input.taxLabel || "Tax / GST",
    taxPercent,
    taxAmount,
    total,
    notes: input.notes,
    includeAuditAppendix,
    auditEntries,
    isPro: input.isPro,
  };
}
