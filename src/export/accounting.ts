import type { InvoiceDocument, ScanResult } from "../types.js";

function csvCell(val: string | number | undefined): string {
  const s = val === undefined ? "" : String(val);
  // Prevent CSV formula injection in spreadsheets & properly quote RFC-4180 values
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function toCsv(headers: string[], rows: Array<Array<string | number | undefined>>): string {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * Standard repository summary CSV (available in Free & Pro).
 */
export function exportRepoSummaryCsv(scan: ScanResult): string {
  const headers = [
    "Repository",
    "Providers",
    "Models",
    "Sessions",
    "Requests",
    "InputTokens",
    "OutputTokens",
    "CacheWriteTokens",
    "CacheReadTokens",
    "TotalTokens",
    "CostUSD",
    "FirstDate",
    "LastDate",
  ];
  const rows = scan.repos.map((r) => [
    r.repoName,
    r.providers.join("; "),
    r.models.join("; "),
    r.sessions,
    r.requests,
    r.inputTokens,
    r.outputTokens,
    r.cacheWriteTokens,
    r.cacheReadTokens,
    r.totalTokens,
    r.costUsd.toFixed(4),
    r.firstDate,
    r.lastDate,
  ]);
  return toCsv(headers, rows);
}

/**
 * Xero Sales Invoice Import CSV format (Pro feature).
 * Matches official Xero CSV template headers.
 */
export function exportXeroInvoiceCsv(doc: InvoiceDocument, accountCode = "200"): string {
  const headers = [
    "*ContactName",
    "EmailAddress",
    "*InvoiceNumber",
    "Reference",
    "*InvoiceDate",
    "*DueDate",
    "Description",
    "*Quantity",
    "*UnitAmount",
    "*AccountCode",
    "*TaxType",
    "Currency",
  ];
  const contactName = doc.client.company || doc.client.name;
  const taxType = doc.taxPercent > 0 ? "Tax on Sales" : "Tax Exempt";
  const rows = doc.lineItems.map((item) => [
    contactName,
    doc.client.email || "",
    doc.invoiceNumber,
    doc.periodLabel,
    doc.issueDate,
    doc.dueDate,
    item.detail ? `${item.description} (${item.detail})` : item.description,
    "1",
    item.amount.toFixed(2),
    accountCode,
    taxType,
    doc.currency,
  ]);
  return toCsv(headers, rows);
}

/**
 * QuickBooks Online Invoice Import CSV format (Pro feature).
 */
export function exportQuickBooksInvoiceCsv(doc: InvoiceDocument): string {
  const headers = [
    "*InvoiceNo",
    "*Customer",
    "*InvoiceDate",
    "*DueDate",
    "Item(Product/Service)",
    "ItemDescription",
    "ItemQuantity",
    "ItemRate",
    "*ItemAmount",
    "ItemTaxCode",
    "Currency",
  ];
  const customer = doc.client.company || doc.client.name;
  const taxCode = doc.taxPercent > 0 ? "TAX" : "NON";
  const rows = doc.lineItems.map((item) => [
    doc.invoiceNumber,
    customer,
    doc.issueDate,
    doc.dueDate,
    item.category === "labor" ? "Software Engineering" : "AI Compute Pass-Through",
    item.detail ? `${item.description} — ${item.detail}` : item.description,
    "1",
    item.amount.toFixed(2),
    item.amount.toFixed(2),
    taxCode,
    doc.currency,
  ]);
  return toCsv(headers, rows);
}
