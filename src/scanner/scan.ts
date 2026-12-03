import { buildDemoUsageRecords } from "../demo/sample-data.js";
import { scanClaudeCodeLogs } from "../parsers/claude-code.js";
import { scanClineLogs } from "../parsers/cline.js";
import { scanCodexLogs } from "../parsers/codex-cli.js";
import { loadImportedRecords } from "../parsers/csv-importer.js";
import { scanGeminiCliLogs } from "../parsers/gemini-cli.js";
import { loadCustomPricing, resolveModelPricing } from "../pricing/models.js";
import type {
  DailySummary,
  ModelSummary,
  ProviderId,
  RepoSummary,
  ScanResult,
  UsageRecord,
} from "../types.js";

export interface ScanOptions {
  demo?: boolean;
  days?: number;
  fromDate?: string; // YYYY-MM-DD
  toDate?: string; // YYYY-MM-DD
  repoFilter?: string[];
  claudeDirs?: string[];
  codexDirs?: string[];
  geminiDirs?: string[];
  clineDirs?: string[];
  includeImports?: boolean;
}

export function aggregateRecords(
  records: UsageRecord[],
  meta: {
    isDemo: boolean;
    fromDate?: string;
    toDate?: string;
    warnings?: string[];
    customPricing?: Record<string, import("../types.js").ModelPricing>;
  },
): ScanResult {
  const repoMap = new Map<
    string,
    RepoSummary & { sessionSet: Set<string>; providerSet: Set<ProviderId>; modelSet: Set<string> }
  >();
  const dailyMap = new Map<string, DailySummary>();
  const modelMap = new Map<string, ModelSummary>();
  const allSessions = new Set<string>();

  let totalCostUsd = 0;
  let totalTokens = 0;
  let totalReasoningTokens = 0;
  let totalReasoningCostUsd = 0;

  for (const rec of records) {
    const recTokens =
      rec.inputTokens + rec.outputTokens + rec.cacheWriteTokens + rec.cacheReadTokens;
    const recReasoning = Math.max(0, Number(rec.reasoningTokens || 0));
    const recReasoningCost =
      recReasoning > 0
        ? (recReasoning / 1_000_000) * resolveModelPricing(rec.model, meta.customPricing).pricing.outputPerMillion
        : 0;
    totalCostUsd += rec.costUsd;
    totalTokens += recTokens;
    totalReasoningTokens += recReasoning;
    totalReasoningCostUsd += recReasoningCost;
    if (rec.sessionId) allSessions.add(`${rec.provider}:${rec.sessionId}`);

    // Repo aggregation
    let rs = repoMap.get(rec.repoName);
    if (!rs) {
      rs = {
        repoName: rec.repoName,
        repoRoot: rec.repoRoot,
        sessions: 0,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        reasoningCostUsd: 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        providers: [],
        models: [],
        firstDate: rec.date,
        lastDate: rec.date,
        sessionSet: new Set(),
        providerSet: new Set(),
        modelSet: new Set(),
      };
      repoMap.set(rec.repoName, rs);
    }
    if (!rs.repoRoot && rec.repoRoot) rs.repoRoot = rec.repoRoot;
    rs.requests += 1;
    rs.inputTokens += rec.inputTokens;
    rs.outputTokens += rec.outputTokens;
    rs.reasoningTokens += recReasoning;
    rs.reasoningCostUsd += recReasoningCost;
    rs.cacheWriteTokens += rec.cacheWriteTokens;
    rs.cacheReadTokens += rec.cacheReadTokens;
    rs.totalTokens += recTokens;
    rs.costUsd += rec.costUsd;
    if (rec.sessionId) rs.sessionSet.add(`${rec.provider}:${rec.sessionId}`);
    rs.providerSet.add(rec.provider);
    rs.modelSet.add(rec.model);
    if (rec.date < rs.firstDate) rs.firstDate = rec.date;
    if (rec.date > rs.lastDate) rs.lastDate = rec.date;

    // Daily aggregation
    let ds = dailyMap.get(rec.date);
    if (!ds) {
      ds = { date: rec.date, requests: 0, totalTokens: 0, costUsd: 0 };
      dailyMap.set(rec.date, ds);
    }
    ds.requests += 1;
    ds.totalTokens += recTokens;
    ds.costUsd += rec.costUsd;

    // Model aggregation
    let ms = modelMap.get(rec.model);
    if (!ms) {
      ms = { model: rec.model, requests: 0, totalTokens: 0, costUsd: 0 };
      modelMap.set(rec.model, ms);
    }
    ms.requests += 1;
    ms.totalTokens += recTokens;
    ms.costUsd += rec.costUsd;
  }

  const repos: RepoSummary[] = Array.from(repoMap.values())
    .map(({ sessionSet, providerSet, modelSet, ...rest }) => ({
      ...rest,
      sessions: Math.max(1, sessionSet.size),
      providers: Array.from(providerSet).sort(),
      models: Array.from(modelSet).sort(),
      costUsd: Math.round(rest.costUsd * 10_000) / 10_000,
      reasoningCostUsd: Math.round(rest.reasoningCostUsd * 10_000) / 10_000,
    }))
    .sort((a, b) => b.costUsd - a.costUsd);

  const daily: DailySummary[] = Array.from(dailyMap.values())
    .map((d) => ({ ...d, costUsd: Math.round(d.costUsd * 10_000) / 10_000 }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const models: ModelSummary[] = Array.from(modelMap.values())
    .map((m) => ({ ...m, costUsd: Math.round(m.costUsd * 10_000) / 10_000 }))
    .sort((a, b) => b.costUsd - a.costUsd);

  return {
    generatedAt: new Date().toISOString(),
    isDemo: meta.isDemo,
    fromDate: meta.fromDate,
    toDate: meta.toDate,
    totalCostUsd: Math.round(totalCostUsd * 10_000) / 10_000,
    totalTokens,
    totalReasoningTokens,
    totalReasoningCostUsd: Math.round(totalReasoningCostUsd * 10_000) / 10_000,
    totalRequests: records.length,
    totalSessions: allSessions.size,
    repos,
    daily,
    models,
    records,
    warnings: meta.warnings ?? [],
  };
}

export function scanUsage(options: ScanOptions = {}): ScanResult {
  const warnings: string[] = [];
  let fromDate = options.fromDate;
  const toDate = options.toDate;

  if (!fromDate && typeof options.days === "number" && options.days > 0) {
    const d = new Date(Date.now() - options.days * 86_400_000);
    fromDate = d.toISOString().slice(0, 10);
  }

  let rawRecords: UsageRecord[];
  let customPricing: Record<string, import("../types.js").ModelPricing> | undefined;
  if (options.demo) {
    rawRecords = buildDemoUsageRecords();
  } else {
    customPricing = loadCustomPricing();
    const claude = scanClaudeCodeLogs(options.claudeDirs, customPricing);
    const codex = scanCodexLogs(options.codexDirs, customPricing);
    const gemini = scanGeminiCliLogs(options.geminiDirs, customPricing);
    const cline = scanClineLogs(options.clineDirs, customPricing);
    const imported = options.includeImports === false ? [] : loadImportedRecords();
    rawRecords = [...claude, ...codex, ...gemini, ...cline, ...imported];
    if (rawRecords.length === 0) {
      warnings.push(
        "No local Claude Code (~/.claude/projects), Codex (~/.codex/sessions), Gemini CLI (~/.gemini/tmp), Cline/Roo Code, or imported CSV records found. Try `promptbill scan --demo` or `promptbill import <file.csv>`.",
      );
    }
  }

  const repoFilterSet = options.repoFilter?.length
    ? new Set(options.repoFilter.map((r) => r.trim().toLowerCase()).filter(Boolean))
    : null;

  const filtered = rawRecords.filter((rec) => {
    if (fromDate && rec.date < fromDate) return false;
    if (toDate && rec.date > toDate) return false;
    if (repoFilterSet && !repoFilterSet.has(rec.repoName.toLowerCase())) return false;
    return true;
  });

  return aggregateRecords(filtered, {
    isDemo: Boolean(options.demo),
    fromDate,
    toDate,
    warnings,
    customPricing,
  });
}

/**
 * Merges multiple developer `ScanResult` JSON exports into one deduplicated
 * team rollup for consolidated agency client invoicing.
 */
export function mergeScanResults(
  scans: ScanResult[],
  options?: { fromDate?: string; toDate?: string; repoFilter?: string[] },
): ScanResult {
  const dedup = new Map<string, UsageRecord>();
  const warnings: string[] = [];
  let anyDemo = false;

  for (const s of scans) {
    if (!s || !Array.isArray(s.records)) continue;
    if (s.isDemo) anyDemo = true;
    for (const rec of s.records) {
      if (!rec?.id) continue;
      dedup.set(rec.id, rec);
    }
    if (Array.isArray(s.warnings)) {
      for (const w of s.warnings) {
        if (!warnings.includes(w)) warnings.push(w);
      }
    }
  }

  const repoFilterSet = options?.repoFilter?.length
    ? new Set(options.repoFilter.map((r) => r.trim().toLowerCase()).filter(Boolean))
    : null;

  const filtered = Array.from(dedup.values()).filter((rec) => {
    if (options?.fromDate && rec.date < options.fromDate) return false;
    if (options?.toDate && rec.date > options.toDate) return false;
    if (repoFilterSet && !repoFilterSet.has(rec.repoName.toLowerCase())) return false;
    return true;
  });

  return aggregateRecords(filtered, {
    isDemo: anyDemo,
    fromDate: options?.fromDate,
    toDate: options?.toDate,
    warnings,
  });
}
