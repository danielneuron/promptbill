import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inferProjectNameFromClaudeDir, resolveRepoFromCwd } from "../git/repo-mapper.js";
import { calculateTokenCostUsd } from "../pricing/models.js";
import type { ModelPricing, UsageRecord } from "../types.js";

function walkJsonlFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsonlFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
  return out;
}

interface RawClaudeUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

interface RawClaudeEvent {
  type?: string;
  uuid?: string;
  requestId?: string;
  sessionId?: string;
  timestamp?: string;
  cwd?: string;
  costUSD?: number;
  message?: {
    id?: string;
    model?: string;
    usage?: RawClaudeUsage;
  };
  usage?: RawClaudeUsage;
  model?: string;
}

/**
 * Parses a single Claude Code JSONL session file.
 * Deduplicates streaming assistant events by `message.id` or `requestId`, keeping the
 * highest token totals reported for that request (prevents streaming double-counting).
 */
export function parseClaudeJsonlContent(
  content: string,
  filePath: string,
  customPricing?: Record<string, ModelPricing>,
): UsageRecord[] {
  const byRequest = new Map<string, UsageRecord>();
  const parentDirName = path.basename(path.dirname(filePath));
  const fallbackRepo = inferProjectNameFromClaudeDir(parentDirName);
  const defaultSessionId = path.basename(filePath, ".jsonl");

  let lastCwd: string | undefined;
  let lineNum = 0;

  for (const rawLine of content.split(/\r?\n/)) {
    lineNum += 1;
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    let evt: RawClaudeEvent;
    try {
      evt = JSON.parse(line) as RawClaudeEvent;
    } catch {
      continue;
    }

    if (evt.cwd && typeof evt.cwd === "string") {
      lastCwd = evt.cwd;
    }

    const usage = evt.message?.usage || evt.usage;
    if (!usage) continue;

    const inputTokens = Number(usage.input_tokens || 0);
    const outputTokens = Number(usage.output_tokens || 0);
    const cacheWriteTokens = Number(usage.cache_creation_input_tokens || 0);
    const cacheReadTokens = Number(usage.cache_read_input_tokens || 0);
    if (inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens <= 0) continue;

    const model = evt.message?.model || evt.model || "claude-sonnet-4-6";
    if (model === "<synthetic>") continue;

    const timestamp =
      typeof evt.timestamp === "string" && !Number.isNaN(Date.parse(evt.timestamp))
        ? new Date(evt.timestamp).toISOString()
        : new Date().toISOString();
    const date = timestamp.slice(0, 10);

    const cwd = evt.cwd || lastCwd;
    const resolved = cwd ? resolveRepoFromCwd(cwd, fallbackRepo) : { repoName: fallbackRepo };

    const dedupeKey =
      evt.message?.id && evt.requestId
        ? `${evt.message.id}:${evt.requestId}`
        : evt.message?.id || evt.requestId || evt.uuid || `${filePath}:${lineNum}`;

    const reportedCost =
      typeof evt.costUSD === "number" && Number.isFinite(evt.costUSD) && evt.costUSD >= 0
        ? evt.costUSD
        : null;
    const costUsd =
      reportedCost !== null
        ? reportedCost
        : calculateTokenCostUsd(
            model,
            { inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens },
            customPricing,
          );

    const candidate: UsageRecord = {
      id: `claude:${dedupeKey}`,
      provider: "claude-code",
      timestamp,
      date,
      model,
      cwd,
      repoName: resolved.repoName,
      repoRoot: resolved.repoRoot,
      sessionId: evt.sessionId || defaultSessionId,
      inputTokens,
      outputTokens,
      cacheWriteTokens,
      cacheReadTokens,
      costUsd,
      costSource: reportedCost !== null ? "reported" : "calculated",
    };

    const prev = byRequest.get(dedupeKey);
    if (!prev) {
      byRequest.set(dedupeKey, candidate);
    } else {
      // Keep the record with larger total token count (final streamed chunk)
      const prevTotal =
        prev.inputTokens + prev.outputTokens + prev.cacheWriteTokens + prev.cacheReadTokens;
      const candTotal =
        candidate.inputTokens +
        candidate.outputTokens +
        candidate.cacheWriteTokens +
        candidate.cacheReadTokens;
      if (candTotal >= prevTotal) {
        byRequest.set(dedupeKey, candidate);
      }
    }
  }

  return Array.from(byRequest.values());
}

export function scanClaudeCodeLogs(
  customDirs?: string[],
  customPricing?: Record<string, ModelPricing>,
): UsageRecord[] {
  const dirs = customDirs ?? [
    path.join(os.homedir(), ".claude", "projects"),
    path.join(os.homedir(), ".config", "claude", "projects"),
  ];
  const seenFiles = new Set<string>();
  const records: UsageRecord[] = [];

  for (const dir of dirs) {
    for (const file of walkJsonlFiles(dir)) {
      const real = path.resolve(file);
      if (seenFiles.has(real)) continue;
      seenFiles.add(real);
      try {
        const text = fs.readFileSync(real, "utf8");
        records.push(...parseClaudeJsonlContent(text, real, customPricing));
      } catch {
        // Skip unreadable files
      }
    }
  }
  return records;
}
