import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelPricing } from "../types.js";

/**
 * Built-in USD pricing per 1,000,000 tokens (2025-2026 public list prices).
 * Users can override or add models via ~/.promptbill/pricing.json.
 */
export const BUILTIN_MODEL_PRICING: Record<string, ModelPricing> = {
  // Anthropic Claude 4.x / 3.x
  "claude-opus-4-6": { inputPerMillion: 5.0, outputPerMillion: 25.0, cacheWritePerMillion: 6.25, cacheReadPerMillion: 0.5 },
  "claude-opus-4-5": { inputPerMillion: 5.0, outputPerMillion: 25.0, cacheWritePerMillion: 6.25, cacheReadPerMillion: 0.5 },
  "claude-opus-4": { inputPerMillion: 15.0, outputPerMillion: 75.0, cacheWritePerMillion: 18.75, cacheReadPerMillion: 1.5 },
  "claude-sonnet-4-6": { inputPerMillion: 3.0, outputPerMillion: 15.0, cacheWritePerMillion: 3.75, cacheReadPerMillion: 0.3 },
  "claude-sonnet-4-5": { inputPerMillion: 3.0, outputPerMillion: 15.0, cacheWritePerMillion: 3.75, cacheReadPerMillion: 0.3 },
  "claude-sonnet-4": { inputPerMillion: 3.0, outputPerMillion: 15.0, cacheWritePerMillion: 3.75, cacheReadPerMillion: 0.3 },
  "claude-3-7-sonnet": { inputPerMillion: 3.0, outputPerMillion: 15.0, cacheWritePerMillion: 3.75, cacheReadPerMillion: 0.3 },
  "claude-3-5-sonnet": { inputPerMillion: 3.0, outputPerMillion: 15.0, cacheWritePerMillion: 3.75, cacheReadPerMillion: 0.3 },
  "claude-haiku-4-5": { inputPerMillion: 1.0, outputPerMillion: 5.0, cacheWritePerMillion: 1.25, cacheReadPerMillion: 0.1 },
  "claude-3-5-haiku": { inputPerMillion: 0.8, outputPerMillion: 4.0, cacheWritePerMillion: 1.0, cacheReadPerMillion: 0.08 },

  // OpenAI GPT-5 / Codex / o-series / GPT-4.1
  "gpt-5.3-codex": { inputPerMillion: 1.75, outputPerMillion: 14.0, cacheWritePerMillion: 1.75, cacheReadPerMillion: 0.175 },
  "gpt-5.2-codex": { inputPerMillion: 1.75, outputPerMillion: 14.0, cacheWritePerMillion: 1.75, cacheReadPerMillion: 0.175 },
  "gpt-5.1-codex": { inputPerMillion: 1.25, outputPerMillion: 10.0, cacheWritePerMillion: 1.25, cacheReadPerMillion: 0.125 },
  "gpt-5-codex": { inputPerMillion: 1.25, outputPerMillion: 10.0, cacheWritePerMillion: 1.25, cacheReadPerMillion: 0.125 },
  "gpt-5-pro": { inputPerMillion: 15.0, outputPerMillion: 120.0, cacheWritePerMillion: 15.0, cacheReadPerMillion: 1.5 },
  "gpt-5-mini": { inputPerMillion: 0.25, outputPerMillion: 2.0, cacheWritePerMillion: 0.25, cacheReadPerMillion: 0.025 },
  "gpt-5-nano": { inputPerMillion: 0.05, outputPerMillion: 0.4, cacheWritePerMillion: 0.05, cacheReadPerMillion: 0.005 },
  "gpt-5": { inputPerMillion: 1.25, outputPerMillion: 10.0, cacheWritePerMillion: 1.25, cacheReadPerMillion: 0.125 },
  "codex-mini": { inputPerMillion: 1.5, outputPerMillion: 6.0, cacheWritePerMillion: 1.5, cacheReadPerMillion: 0.375 },
  "gpt-4.1-mini": { inputPerMillion: 0.4, outputPerMillion: 1.6, cacheWritePerMillion: 0.4, cacheReadPerMillion: 0.1 },
  "gpt-4.1-nano": { inputPerMillion: 0.1, outputPerMillion: 0.4, cacheWritePerMillion: 0.1, cacheReadPerMillion: 0.025 },
  "gpt-4.1": { inputPerMillion: 2.0, outputPerMillion: 8.0, cacheWritePerMillion: 2.0, cacheReadPerMillion: 0.5 },
  "gpt-4o-mini": { inputPerMillion: 0.15, outputPerMillion: 0.6, cacheWritePerMillion: 0.15, cacheReadPerMillion: 0.075 },
  "gpt-4o": { inputPerMillion: 2.5, outputPerMillion: 10.0, cacheWritePerMillion: 2.5, cacheReadPerMillion: 1.25 },
  "o3-mini": { inputPerMillion: 1.1, outputPerMillion: 4.4, cacheWritePerMillion: 1.1, cacheReadPerMillion: 0.55 },
  "o3": { inputPerMillion: 2.0, outputPerMillion: 8.0, cacheWritePerMillion: 2.0, cacheReadPerMillion: 0.5 },
  "o4-mini": { inputPerMillion: 1.1, outputPerMillion: 4.4, cacheWritePerMillion: 1.1, cacheReadPerMillion: 0.275 },

  // Google Gemini
  "gemini-3-pro": { inputPerMillion: 2.0, outputPerMillion: 12.0, cacheWritePerMillion: 2.0, cacheReadPerMillion: 0.2 },
  "gemini-3-flash": { inputPerMillion: 0.5, outputPerMillion: 3.0, cacheWritePerMillion: 0.5, cacheReadPerMillion: 0.05 },
  "gemini-2.5-pro": { inputPerMillion: 1.25, outputPerMillion: 10.0, cacheWritePerMillion: 1.25, cacheReadPerMillion: 0.31 },
  "gemini-2.5-flash": { inputPerMillion: 0.3, outputPerMillion: 2.5, cacheWritePerMillion: 0.3, cacheReadPerMillion: 0.075 },

  // DeepSeek
  "deepseek-r1": { inputPerMillion: 0.55, outputPerMillion: 2.19, cacheWritePerMillion: 0.55, cacheReadPerMillion: 0.14 },
  "deepseek-reasoner": { inputPerMillion: 0.55, outputPerMillion: 2.19, cacheWritePerMillion: 0.55, cacheReadPerMillion: 0.14 },
  "deepseek-v3": { inputPerMillion: 0.27, outputPerMillion: 1.1, cacheWritePerMillion: 0.27, cacheReadPerMillion: 0.07 },
  "deepseek-chat": { inputPerMillion: 0.27, outputPerMillion: 1.1, cacheWritePerMillion: 0.27, cacheReadPerMillion: 0.07 },
};

const FALLBACK_PRICING: ModelPricing = {
  inputPerMillion: 2.5,
  outputPerMillion: 10.0,
  cacheWritePerMillion: 3.0,
  cacheReadPerMillion: 0.25,
};

export function getConfigDir(): string {
  return process.env.PROMPTBILL_HOME || path.join(os.homedir(), ".promptbill");
}

export function loadCustomPricing(): Record<string, ModelPricing> {
  const filePath = path.join(getConfigDir(), "pricing.json");
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, Partial<ModelPricing>>;
    const out: Record<string, ModelPricing> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v?.inputPerMillion === "number" && typeof v?.outputPerMillion === "number") {
        out[k.toLowerCase()] = {
          inputPerMillion: v.inputPerMillion,
          outputPerMillion: v.outputPerMillion,
          cacheWritePerMillion: v.cacheWritePerMillion ?? v.inputPerMillion,
          cacheReadPerMillion: v.cacheReadPerMillion ?? v.inputPerMillion * 0.1,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function normalizeModelName(model: string): string {
  const cleaned = model.trim().toLowerCase();
  // Strip provider prefix like "anthropic/" or "openai/"
  const withoutProvider = cleaned.includes("/") ? cleaned.split("/").pop() || cleaned : cleaned;
  // Strip trailing date stamp like "-20250514" or "-2026-01-15"
  return withoutProvider
    .replace(/-\d{8}$/, "")
    .replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

export function resolveModelPricing(
  model: string,
  customPricing?: Record<string, ModelPricing>,
): { pricing: ModelPricing; matchedKey: string | null } {
  const table: Record<string, ModelPricing> = {
    ...BUILTIN_MODEL_PRICING,
    ...(customPricing ?? loadCustomPricing()),
  };
  const norm = normalizeModelName(model);
  if (table[norm]) return { pricing: table[norm], matchedKey: norm };

  // Longest prefix / substring match so "claude-sonnet-4-5-thinking" matches "claude-sonnet-4-5" before "claude-sonnet-4"
  const keys = Object.keys(table).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (norm.startsWith(key) || norm.includes(key)) {
      return { pricing: table[key], matchedKey: key };
    }
  }
  return { pricing: FALLBACK_PRICING, matchedKey: null };
}

export function calculateTokenCostUsd(
  model: string,
  tokens: {
    inputTokens: number;
    outputTokens: number;
    cacheWriteTokens?: number;
    cacheReadTokens?: number;
  },
  customPricing?: Record<string, ModelPricing>,
): number {
  const { pricing } = resolveModelPricing(model, customPricing);
  const input = Math.max(0, tokens.inputTokens || 0);
  const output = Math.max(0, tokens.outputTokens || 0);
  const cacheWrite = Math.max(0, tokens.cacheWriteTokens || 0);
  const cacheRead = Math.max(0, tokens.cacheReadTokens || 0);

  const cost =
    (input * pricing.inputPerMillion +
      output * pricing.outputPerMillion +
      cacheWrite * pricing.cacheWritePerMillion +
      cacheRead * pricing.cacheReadPerMillion) /
    1_000_000;

  return Math.round(cost * 1_000_000) / 1_000_000;
}
