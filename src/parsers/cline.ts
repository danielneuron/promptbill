import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveRepoFromCwd } from "../git/repo-mapper.js";
import { calculateTokenCostUsd } from "../pricing/models.js";
import type { ModelPricing, ProviderId, UsageRecord } from "../types.js";

interface RawUiMessage {
  ts?: number;
  type?: string;
  say?: string;
  text?: string;
}

interface RawApiReqPayload {
  tokensIn?: number;
  tokensOut?: number;
  cacheReads?: number;
  cacheWrites?: number;
  cost?: number;
  model?: string;
  apiProtocol?: string;
}

const EDITOR_DIRS = ["Code", "Cursor", "Windsurf", "VSCodium", "Antigravity", "Code - Insiders"];
const EXTENSION_PROVIDERS: Array<{ extId: string; provider: "cline" | "roo-code" }> = [
  { extId: "saoudrizwan.claude-dev", provider: "cline" },
  { extId: "rooveterinaryinc.roo-cline", provider: "roo-code" },
];

export function getDefaultClineTaskDirs(): Array<{ dir: string; provider: "cline" | "roo-code" }> {
  const home = os.homedir();
  const baseConfigDirs: string[] = [
    path.join(home, ".config"),
    path.join(home, "Library", "Application Support"),
  ];
  if (process.env.APPDATA) {
    baseConfigDirs.push(process.env.APPDATA);
  }
  const results: Array<{ dir: string; provider: "cline" | "roo-code" }> = [];
  for (const base of baseConfigDirs) {
    for (const editor of EDITOR_DIRS) {
      for (const { extId, provider } of EXTENSION_PROVIDERS) {
        const tasksDir = path.join(base, editor, "User", "globalStorage", extId, "tasks");
        if (fs.existsSync(tasksDir)) {
          results.push({ dir: tasksDir, provider });
        }
      }
    }
  }
  return results;
}

/**
 * Extracts workspace CWD from Cline/Roo Code sibling task files (`task_metadata.json` or `api_conversation_history.json`).
 */
export function extractClineTaskCwd(taskDir: string): string | undefined {
  const metaPath = path.join(taskDir, "task_metadata.json");
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
        cwd?: string;
        workspacePath?: string;
        projectPath?: string;
      };
      const candidate = meta.cwd || meta.workspacePath || meta.projectPath;
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    } catch {
      // ignore malformed metadata
    }
  }

  const historyPath = path.join(taskDir, "api_conversation_history.json");
  if (fs.existsSync(historyPath)) {
    try {
      // Read up to first 64 KB to find environment_details CWD without loading huge histories
      const fd = fs.openSync(historyPath, "r");
      try {
        const buf = Buffer.alloc(65_536);
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
        const snippet = buf.toString("utf8", 0, bytesRead);
        const match = snippet.match(/Current Working Directory \(([^)\r\n]+)\)/);
        if (match && match[1]) return match[1].trim();
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // ignore unreadable history
    }
  }
  return undefined;
}

/**
 * Parses a Cline or Roo Code `ui_messages.json` payload into UsageRecords.
 */
export function parseClineUiMessagesContent(
  content: string,
  options: {
    taskId: string;
    provider?: "cline" | "roo-code";
    cwd?: string;
    fallbackModel?: string;
    customPricing?: Record<string, ModelPricing>;
  },
): UsageRecord[] {
  let messages: RawUiMessage[];
  try {
    const parsed = JSON.parse(content);
    if (!Array.isArray(parsed)) return [];
    messages = parsed as RawUiMessage[];
  } catch {
    return [];
  }

  const provider: ProviderId = options.provider ?? "cline";
  const resolved = resolveRepoFromCwd(options.cwd, provider);
  const records: UsageRecord[] = [];

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || msg.type !== "say" || msg.say !== "api_req_started" || typeof msg.text !== "string") {
      continue;
    }

    let payload: RawApiReqPayload;
    try {
      payload = JSON.parse(msg.text) as RawApiReqPayload;
    } catch {
      continue;
    }

    const inputTokens = Math.max(0, Number(payload.tokensIn || 0));
    const outputTokens = Math.max(0, Number(payload.tokensOut || 0));
    const cacheReadTokens = Math.max(0, Number(payload.cacheReads || 0));
    const cacheWriteTokens = Math.max(0, Number(payload.cacheWrites || 0));
    const reportedCost = Number(payload.cost || 0);

    if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens <= 0 && reportedCost <= 0) {
      continue;
    }

    const model =
      (typeof payload.model === "string" && payload.model.trim()) ||
      options.fallbackModel ||
      "claude-sonnet-4-6";

    const tsNum = typeof msg.ts === "number" && Number.isFinite(msg.ts) ? msg.ts : Date.now();
    const timestamp = new Date(tsNum).toISOString();
    const date = timestamp.slice(0, 10);

    const hasReported = Number.isFinite(reportedCost) && reportedCost > 0;
    const costUsd = hasReported
      ? Math.round(reportedCost * 1_000_000) / 1_000_000
      : calculateTokenCostUsd(
          model,
          { inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens },
          options.customPricing,
        );

    records.push({
      id: `${provider}:${options.taskId}:${msg.ts ?? i}:${i}`,
      provider,
      timestamp,
      date,
      model,
      cwd: options.cwd,
      repoName: resolved.repoName,
      repoRoot: resolved.repoRoot,
      sessionId: options.taskId,
      inputTokens,
      outputTokens,
      cacheWriteTokens,
      cacheReadTokens,
      costUsd,
      costSource: hasReported ? "reported" : "calculated",
    });
  }

  return records;
}

export function scanClineLogs(
  customDirs?: string[],
  customPricing?: Record<string, ModelPricing>,
): UsageRecord[] {
  const sources: Array<{ dir: string; provider: "cline" | "roo-code" }> = customDirs
    ? customDirs.map((dir) => ({
        dir,
        provider: dir.toLowerCase().includes("roo") ? "roo-code" : "cline",
      }))
    : getDefaultClineTaskDirs();

  const records: UsageRecord[] = [];
  for (const { dir, provider } of sources) {
    if (!fs.existsSync(dir)) continue;
    let taskEntries: fs.Dirent[];
    try {
      taskEntries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of taskEntries) {
      if (!entry.isDirectory()) continue;
      const taskDir = path.join(dir, entry.name);
      const uiPath = path.join(taskDir, "ui_messages.json");
      if (!fs.existsSync(uiPath)) continue;
      try {
        const content = fs.readFileSync(uiPath, "utf8");
        const cwd = extractClineTaskCwd(taskDir);
        records.push(
          ...parseClineUiMessagesContent(content, {
            taskId: entry.name,
            provider,
            cwd,
            customPricing,
          }),
        );
      } catch {
        // skip unreadable task files
      }
    }
  }
  return records;
}
