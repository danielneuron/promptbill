import fs from "node:fs";
import path from "node:path";
import { calculateTokenCostUsd, getConfigDir } from "../pricing/models.js";
import type { ModelPricing, ProviderId, UsageRecord } from "../types.js";

/**
 * RFC-4180 compliant CSV parser (handles quoted fields, escaped quotes, embedded newlines).
 */
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const text = csvText.replace(/^\uFEFF/, ""); // Strip UTF-8 BOM
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  }
  return rows;
}

function toNum(val: string | undefined): number {
  if (!val) return 0;
  const cleaned = val.replace(/[$,\s]/g, "").trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function normalizeDate(raw: string | undefined): { timestamp: string; date: string } {
  if (raw && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return { timestamp: `${trimmed}T12:00:00.000Z`, date: trimmed };
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) {
      const iso = new Date(parsed).toISOString();
      return { timestamp: iso, date: iso.slice(0, 10) };
    }
  }
  const iso = new Date().toISOString();
  return { timestamp: iso, date: iso.slice(0, 10) };
}

function detectProvider(headers: string[]): ProviderId {
  const joined = headers.join("|").toLowerCase();
  if (joined.includes("generation_id") || joined.includes("openrouter") || joined.includes("cost_total")) {
    return "openrouter-csv";
  }
  if (joined.includes("kind") && joined.includes("max mode")) {
    return "cursor-csv";
  }
  if (joined.includes("cache_creation") || joined.includes("anthropic") || joined.includes("usage_date_utc")) {
    return "anthropic-csv";
  }
  if (joined.includes("prompt_tokens") || joined.includes("n_context_tokens_total") || joined.includes("openai")) {
    return "openai-csv";
  }
  return "custom-csv";
}

function pickField(obj: Record<string, string>, aliases: string[]): string | undefined {
  for (const key of aliases) {
    if (obj[key] !== undefined && obj[key] !== "") return obj[key];
  }
  return undefined;
}

/**
 * Parses usage CSV exports from Anthropic Console, OpenAI Usage, OpenRouter, Cursor, or generic CSVs.
 */
export function parseUsageCsv(
  csvText: string,
  defaultProject: string,
  customPricing?: Record<string, ModelPricing>,
): { provider: ProviderId; records: UsageRecord[] } {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    return { provider: "custom-csv", records: [] };
  }

  const rawHeaders = rows[0].map((h) => h.trim());
  const normHeaders = rawHeaders.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
  const provider = detectProvider(rawHeaders);
  const records: UsageRecord[] = [];

  for (let i = 1; i < rows.length; i += 1) {
    const cells = rows[i];
    const obj: Record<string, string> = {};
    for (let c = 0; c < normHeaders.length; c += 1) {
      obj[normHeaders[c]] = (cells[c] ?? "").trim();
    }

    const model =
      pickField(obj, ["model", "model_name", "model_id", "engine"]) ||
      (provider === "cursor-csv" ? "claude-sonnet-4-6" : "unknown-model");

    const rawDate = pickField(obj, [
      "date",
      "timestamp",
      "created_at",
      "usage_date_utc",
      "time",
      "day",
    ]);
    const { timestamp, date } = normalizeDate(rawDate);

    const project =
      pickField(obj, ["project", "repo", "repository", "workspace", "api_key_name", "tag"]) ||
      defaultProject;

    const inputTokens = toNum(
      pickField(obj, [
        "input_tokens",
        "prompt_tokens",
        "tokens_prompt",
        "n_context_tokens_total",
        "input_w_cache_write",
        "input",
      ]),
    );
    const outputTokens = toNum(
      pickField(obj, [
        "output_tokens",
        "completion_tokens",
        "tokens_completion",
        "n_generated_tokens_total",
        "output",
      ]),
    );
    const cacheWriteTokens = toNum(
      pickField(obj, ["cache_creation_input_tokens", "cache_write_tokens", "cache_write"]),
    );
    const cacheReadTokens = toNum(
      pickField(obj, ["cache_read_input_tokens", "cache_read_tokens", "cached_tokens", "cache_read"]),
    );

    const rawCost = pickField(obj, [
      "cost_usd",
      "cost",
      "cost_total",
      "total_cost",
      "amount_usd",
      "amount",
      "price",
    ]);
    const hasReportedCost = rawCost !== undefined && rawCost.trim() !== "";
    const reportedCost = hasReportedCost ? toNum(rawCost) : 0;

    if (!hasReportedCost && inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens <= 0) {
      continue;
    }

    const costUsd = hasReportedCost
      ? Math.round(reportedCost * 1_000_000) / 1_000_000
      : calculateTokenCostUsd(
          model,
          { inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens },
          customPricing,
        );

    records.push({
      id: `${provider}:${project}:${date}:${i}`,
      provider,
      timestamp,
      date,
      model,
      repoName: project,
      sessionId: `${provider}-${date}`,
      inputTokens,
      outputTokens,
      cacheWriteTokens,
      cacheReadTokens,
      costUsd,
      costSource: hasReportedCost ? "reported" : "calculated",
    });
  }

  return { provider, records };
}

export function getImportsFilePath(): string {
  return path.join(getConfigDir(), "imports.json");
}

export function loadImportedRecords(): UsageRecord[] {
  const file = getImportsFilePath();
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as UsageRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveImportedRecords(newRecords: UsageRecord[]): { added: number; total: number } {
  const dir = getConfigDir();
  fs.mkdirSync(dir, { recursive: true });
  const existing = loadImportedRecords();
  const map = new Map<string, UsageRecord>();
  for (const r of existing) map.set(r.id, r);
  let added = 0;
  for (const r of newRecords) {
    if (!map.has(r.id)) added += 1;
    map.set(r.id, r);
  }
  const merged = Array.from(map.values());
  fs.writeFileSync(getImportsFilePath(), JSON.stringify(merged, null, 2), "utf8");
  return { added, total: merged.length };
}
