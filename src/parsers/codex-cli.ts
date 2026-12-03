import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveRepoFromCwd } from "../git/repo-mapper.js";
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

interface CodexTokenUsage {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
  reasoning_output_tokens?: number;
  total_tokens?: number;
}

interface RawCodexEvent {
  timestamp?: string;
  type?: string;
  payload?: {
    type?: string;
    id?: string;
    cwd?: string;
    model?: string;
    info?: {
      model?: string;
      model_name?: string;
      last_token_usage?: CodexTokenUsage;
      total_token_usage?: CodexTokenUsage;
    };
  };
}

/**
 * Parses an OpenAI Codex CLI JSONL session file.
 * Handles both per-turn `last_token_usage` events and cumulative `total_token_usage`
 * deltas so tokens are never double-counted.
 */
export function parseCodexJsonlContent(
  content: string,
  filePath: string,
  customPricing?: Record<string, ModelPricing>,
): UsageRecord[] {
  const records: UsageRecord[] = [];
  const defaultSessionId = path.basename(filePath, ".jsonl");
  let sessionId = defaultSessionId;
  let currentCwd: string | undefined;
  let currentModel = "gpt-5.2-codex";
  let prevTotalInput = 0;
  let prevTotalCached = 0;
  let prevTotalOutput = 0;
  let prevTotalReasoning = 0;
  let eventIndex = 0;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    let evt: RawCodexEvent;
    try {
      evt = JSON.parse(line) as RawCodexEvent;
    } catch {
      continue;
    }

    if (evt.type === "session_meta" && evt.payload) {
      if (evt.payload.id) sessionId = evt.payload.id;
      if (evt.payload.cwd) currentCwd = evt.payload.cwd;
      if (evt.payload.model) currentModel = evt.payload.model;
      continue;
    }

    if (evt.type === "turn_context" && evt.payload) {
      if (evt.payload.cwd) currentCwd = evt.payload.cwd;
      if (evt.payload.model) currentModel = evt.payload.model;
      continue;
    }

    if (evt.type === "event_msg" && evt.payload?.type === "token_count") {
      const info = evt.payload.info;
      if (!info) continue;
      if (info.model || info.model_name) {
        currentModel = info.model || info.model_name || currentModel;
      }

      let rawInput = 0;
      let cachedInput = 0;
      let outputTokens = 0;
      let reasoningTokens = 0;

      if (info.total_token_usage) {
        // Prefer monotonic deltas off total_token_usage so repeated heartbeat events
        // echoing last_token_usage are never double-counted.
        const tIn = Number(info.total_token_usage.input_tokens || 0);
        const tCached = Number(info.total_token_usage.cached_input_tokens || 0);
        const tReason = Number(info.total_token_usage.reasoning_output_tokens || 0);
        const tOut = Number(info.total_token_usage.output_tokens || 0) + tReason;
        rawInput = Math.max(0, tIn - prevTotalInput);
        cachedInput = Math.max(0, tCached - prevTotalCached);
        outputTokens = Math.max(0, tOut - prevTotalOutput);
        reasoningTokens = Math.max(0, tReason - prevTotalReasoning);
        prevTotalInput = Math.max(prevTotalInput, tIn);
        prevTotalCached = Math.max(prevTotalCached, tCached);
        prevTotalOutput = Math.max(prevTotalOutput, tOut);
        prevTotalReasoning = Math.max(prevTotalReasoning, tReason);
      } else if (info.last_token_usage) {
        rawInput = Number(info.last_token_usage.input_tokens || 0);
        cachedInput = Number(info.last_token_usage.cached_input_tokens || 0);
        reasoningTokens = Number(info.last_token_usage.reasoning_output_tokens || 0);
        outputTokens = Number(info.last_token_usage.output_tokens || 0) + reasoningTokens;
      }

      // OpenAI reports cached_input_tokens as a subset of input_tokens
      const nonCachedInput = Math.max(0, rawInput - cachedInput);
      if (nonCachedInput + cachedInput + outputTokens <= 0) continue;

      eventIndex += 1;
      const timestamp =
        typeof evt.timestamp === "string" && !Number.isNaN(Date.parse(evt.timestamp))
          ? new Date(evt.timestamp).toISOString()
          : new Date().toISOString();
      const date = timestamp.slice(0, 10);
      const resolved = resolveRepoFromCwd(currentCwd, "codex-unassigned");

      const costUsd = calculateTokenCostUsd(
        currentModel,
        {
          inputTokens: nonCachedInput,
          outputTokens,
          cacheWriteTokens: 0,
          cacheReadTokens: cachedInput,
        },
        customPricing,
      );

      records.push({
        id: `codex:${sessionId}:${eventIndex}`,
        provider: "codex-cli",
        timestamp,
        date,
        model: currentModel,
        cwd: currentCwd,
        repoName: resolved.repoName,
        repoRoot: resolved.repoRoot,
        sessionId,
        inputTokens: nonCachedInput,
        outputTokens,
        reasoningTokens,
        cacheWriteTokens: 0,
        cacheReadTokens: cachedInput,
        costUsd,
        costSource: "calculated",
      });
    }
  }

  return records;
}

export function scanCodexLogs(
  customDirs?: string[],
  customPricing?: Record<string, ModelPricing>,
): UsageRecord[] {
  const dirs = customDirs ?? [path.join(os.homedir(), ".codex", "sessions")];
  const records: UsageRecord[] = [];
  for (const dir of dirs) {
    for (const file of walkJsonlFiles(dir)) {
      try {
        const text = fs.readFileSync(file, "utf8");
        records.push(...parseCodexJsonlContent(text, file, customPricing));
      } catch {
        // Skip unreadable files
      }
    }
  }
  return records;
}
