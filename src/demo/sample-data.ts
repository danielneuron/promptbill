import { calculateTokenCostUsd } from "../pricing/models.js";
import type { ClientProfile, ProviderId, UsageRecord } from "../types.js";

export const DEMO_CLIENTS: ClientProfile[] = [
  {
    id: "acme-fintech",
    name: "Elena Vance",
    company: "Acme FinTech Pty Ltd",
    email: "ap@acmefintech.example",
    address: "Level 14, 200 George St, Sydney NSW 2000",
    repos: ["acme-payments-api", "acme-web-portal"],
    defaultMarkupPercent: 15,
    defaultTaxPercent: 10,
    defaultCurrency: "USD",
    hourlyRate: 135,
    paymentTerms: "Net 14 days",
  },
  {
    id: "northstar-health",
    name: "Marcus Chen",
    company: "NorthStar Health Labs",
    email: "billing@northstar.example",
    address: "420 Collins St, Melbourne VIC 3000",
    repos: ["northstar-fhir-sync"],
    defaultMarkupPercent: 10,
    defaultTaxPercent: 10,
    defaultCurrency: "USD",
    hourlyRate: 150,
    paymentTerms: "Net 7 days",
  },
];

interface SeedRow {
  daysAgo: number;
  provider: ProviderId;
  model: string;
  repoName: string;
  sessionId: string;
  input: number;
  output: number;
  reasoning?: number;
  cacheWrite: number;
  cacheRead: number;
}

const DEMO_SEEDS: SeedRow[] = [
  { daysAgo: 18, provider: "claude-code", model: "claude-sonnet-4-6", repoName: "acme-payments-api", sessionId: "sess-a1", input: 420_000, output: 118_000, cacheWrite: 680_000, cacheRead: 4_200_000 },
  { daysAgo: 16, provider: "claude-code", model: "claude-opus-4-6", repoName: "acme-payments-api", sessionId: "sess-a2", input: 280_000, output: 96_000, cacheWrite: 410_000, cacheRead: 3_100_000 },
  { daysAgo: 14, provider: "codex-cli", model: "gpt-5.2-codex", repoName: "acme-web-portal", sessionId: "sess-a3", input: 510_000, output: 145_000, reasoning: 58_000, cacheWrite: 0, cacheRead: 1_900_000 },
  { daysAgo: 12, provider: "claude-code", model: "claude-sonnet-4-6", repoName: "acme-web-portal", sessionId: "sess-a4", input: 390_000, output: 104_000, cacheWrite: 520_000, cacheRead: 3_600_000 },
  { daysAgo: 10, provider: "claude-code", model: "claude-opus-4-6", repoName: "northstar-fhir-sync", sessionId: "sess-n1", input: 610_000, output: 182_000, cacheWrite: 740_000, cacheRead: 5_400_000 },
  { daysAgo: 8, provider: "codex-cli", model: "gpt-5.2-codex", repoName: "northstar-fhir-sync", sessionId: "sess-n2", input: 440_000, output: 130_000, reasoning: 52_000, cacheWrite: 0, cacheRead: 2_300_000 },
  { daysAgo: 6, provider: "openrouter-csv", model: "claude-sonnet-4-6", repoName: "acme-payments-api", sessionId: "sess-a5", input: 330_000, output: 88_000, cacheWrite: 290_000, cacheRead: 2_100_000 },
  { daysAgo: 4, provider: "claude-code", model: "claude-sonnet-4-6", repoName: "acme-payments-api", sessionId: "sess-a6", input: 485_000, output: 142_000, cacheWrite: 640_000, cacheRead: 4_850_000 },
  { daysAgo: 3, provider: "claude-code", model: "claude-haiku-4-5", repoName: "internal-dotfiles", sessionId: "sess-i1", input: 190_000, output: 44_000, cacheWrite: 120_000, cacheRead: 850_000 },
  { daysAgo: 2, provider: "codex-cli", model: "gpt-5.3-codex", repoName: "acme-web-portal", sessionId: "sess-a7", input: 360_000, output: 112_000, reasoning: 44_000, cacheWrite: 0, cacheRead: 1_750_000 },
  { daysAgo: 1, provider: "gemini-cli", model: "gemini-2.5-pro", repoName: "northstar-fhir-sync", sessionId: "sess-n3", input: 310_000, output: 92_000, reasoning: 38_000, cacheWrite: 0, cacheRead: 3_250_000 },
];

export function buildDemoUsageRecords(referenceDate = new Date()): UsageRecord[] {
  return DEMO_SEEDS.map((seed, idx) => {
    const dt = new Date(referenceDate.getTime() - seed.daysAgo * 86_400_000);
    const iso = dt.toISOString();
    const date = iso.slice(0, 10);
    const costUsd = calculateTokenCostUsd(seed.model, {
      inputTokens: seed.input,
      outputTokens: seed.output,
      cacheWriteTokens: seed.cacheWrite,
      cacheReadTokens: seed.cacheRead,
    });
    return {
      id: `demo-${idx + 1}`,
      provider: seed.provider,
      timestamp: iso,
      date,
      model: seed.model,
      cwd: `/workspace/clients/${seed.repoName}`,
      repoName: seed.repoName,
      repoRoot: `/workspace/clients/${seed.repoName}`,
      sessionId: seed.sessionId,
      inputTokens: seed.input,
      outputTokens: seed.output,
      reasoningTokens: seed.reasoning ?? 0,
      cacheWriteTokens: seed.cacheWrite,
      cacheReadTokens: seed.cacheRead,
      costUsd,
      costSource: "calculated",
    };
  });
}
