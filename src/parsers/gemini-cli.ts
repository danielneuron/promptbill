import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveRepoFromCwd } from "../git/repo-mapper.js";
import { calculateTokenCostUsd } from "../pricing/models.js";
import type { ModelPricing, UsageRecord } from "../types.js";

function walkFiles(dir: string, predicate: (name: string) => boolean, out: string[] = []): string[] {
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
      walkFiles(full, predicate, out);
    } else if (entry.isFile() && predicate(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

interface RawGeminiSession {
  sessionId?: string;
  cwd?: string;
  projectRoot?: string;
  startTime?: string;
  messages?: Array<{
    id?: string;
    timestamp?: string;
    model?: string;
    tokens?: {
      input?: number;
      output?: number;
      cached?: number;
      thoughts?: number;
    };
  }>;
}

/**
 * Parses Gemini CLI session JSON logs (`~/.gemini/tmp/<hash>/chats/session-*.json`).
 */
export function parseGeminiSessionContent(
  content: string,
  filePath: string,
  customPricing?: Record<string, ModelPricing>,
): UsageRecord[] {
  let data: RawGeminiSession;
  try {
    data = JSON.parse(content) as RawGeminiSession;
  } catch {
    return [];
  }
  if (!Array.isArray(data.messages)) return [];

  const sessionId = data.sessionId || path.basename(filePath, ".json");
  const cwd = data.cwd || data.projectRoot;
  const resolved = resolveRepoFromCwd(cwd, "gemini-cli");
  const records: UsageRecord[] = [];

  for (let i = 0; i < data.messages.length; i += 1) {
    const msg = data.messages[i];
    if (!msg?.tokens) continue;
    const rawInput = Number(msg.tokens.input || 0);
    const cached = Number(msg.tokens.cached || 0);
    const thoughts = Number(msg.tokens.thoughts || 0);
    const output = Number(msg.tokens.output || 0) + thoughts;
    const nonCachedInput = Math.max(0, rawInput - cached);
    if (nonCachedInput + cached + output <= 0) continue;

    const model = msg.model || "gemini-2.5-pro";
    const tsRaw = msg.timestamp || data.startTime;
    const timestamp =
      typeof tsRaw === "string" && !Number.isNaN(Date.parse(tsRaw))
        ? new Date(tsRaw).toISOString()
        : new Date().toISOString();
    const date = timestamp.slice(0, 10);

    const costUsd = calculateTokenCostUsd(
      model,
      {
        inputTokens: nonCachedInput,
        outputTokens: output,
        cacheWriteTokens: 0,
        cacheReadTokens: cached,
      },
      customPricing,
    );

    records.push({
      id: `gemini:${sessionId}:${msg.id || i}`,
      provider: "gemini-cli",
      timestamp,
      date,
      model,
      cwd,
      repoName: resolved.repoName,
      repoRoot: resolved.repoRoot,
      sessionId,
      inputTokens: nonCachedInput,
      outputTokens: output,
      reasoningTokens: thoughts,
      cacheWriteTokens: 0,
      cacheReadTokens: cached,
      costUsd,
      costSource: "calculated",
    });
  }

  return records;
}

export function scanGeminiCliLogs(
  customDirs?: string[],
  customPricing?: Record<string, ModelPricing>,
): UsageRecord[] {
  const dirs = customDirs ?? [path.join(os.homedir(), ".gemini", "tmp")];
  const records: UsageRecord[] = [];
  for (const dir of dirs) {
    const files = walkFiles(dir, (name) => name.startsWith("session-") && name.endsWith(".json"));
    for (const file of files) {
      try {
        const text = fs.readFileSync(file, "utf8");
        records.push(...parseGeminiSessionContent(text, file, customPricing));
      } catch {
        // skip unreadable files
      }
    }
  }
  return records;
}
