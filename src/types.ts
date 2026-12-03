export type ProviderId =
  | "claude-code"
  | "codex-cli"
  | "gemini-cli"
  | "cline"
  | "roo-code"
  | "anthropic-csv"
  | "openai-csv"
  | "openrouter-csv"
  | "cursor-csv"
  | "custom-csv";

export interface UsageRecord {
  id: string;
  provider: ProviderId;
  timestamp: string; // ISO-8601
  date: string; // YYYY-MM-DD
  model: string;
  cwd?: string;
  repoName: string;
  repoRoot?: string;
  sessionId?: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  costSource: "reported" | "calculated";
}

export interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheWritePerMillion: number;
  cacheReadPerMillion: number;
}

export interface RepoSummary {
  repoName: string;
  repoRoot?: string;
  sessions: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  reasoningCostUsd: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  costUsd: number;
  providers: ProviderId[];
  models: string[];
  firstDate: string;
  lastDate: string;
}

export interface DailySummary {
  date: string;
  requests: number;
  totalTokens: number;
  costUsd: number;
}

export interface ModelSummary {
  model: string;
  requests: number;
  totalTokens: number;
  costUsd: number;
}

export interface ScanResult {
  generatedAt: string;
  isDemo: boolean;
  fromDate?: string;
  toDate?: string;
  totalCostUsd: number;
  totalTokens: number;
  totalReasoningTokens: number;
  totalReasoningCostUsd: number;
  totalRequests: number;
  totalSessions: number;
  repos: RepoSummary[];
  daily: DailySummary[];
  models: ModelSummary[];
  records: UsageRecord[];
  warnings: string[];
}

export interface ClientProfile {
  id: string;
  name: string;
  company?: string;
  email?: string;
  address?: string;
  repos: string[];
  defaultMarkupPercent: number;
  defaultTaxPercent: number;
  defaultCurrency: "USD" | "AUD" | "EUR" | "GBP";
  hourlyRate?: number;
  paymentTerms?: string;
}

export interface SellerProfile {
  name: string;
  email?: string;
  taxId?: string;
  address?: string;
  paymentDetails?: string;
}

export interface InvoiceLineItem {
  description: string;
  detail?: string;
  quantity: string;
  unitPrice: number;
  amount: number;
  category: "ai-compute" | "labor" | "markup";
}

export interface InvoiceAuditEntry {
  date: string;
  repo: string;
  model: string;
  tokens: number;
  costUsd: number;
  commitHint?: string;
}

export interface InvoiceDocument {
  invoiceNumber: string;
  issueDate: string;
  dueDate: string;
  currency: "USD" | "AUD" | "EUR" | "GBP";
  exchangeRate: number; // Multiplier from USD to currency
  seller: SellerProfile;
  client: {
    name: string;
    company?: string;
    email?: string;
    address?: string;
  };
  periodLabel: string;
  lineItems: InvoiceLineItem[];
  subtotal: number;
  markupPercent: number;
  markupAmount: number;
  taxLabel: string;
  taxPercent: number;
  taxAmount: number;
  total: number;
  notes?: string;
  includeAuditAppendix: boolean;
  auditEntries: InvoiceAuditEntry[];
  isPro: boolean;
}

export interface LicenseState {
  active: boolean;
  tier: "free" | "pro";
  key?: string;
  activationId?: string;
  organizationId?: string;
  customerEmail?: string;
  label?: string;
  activatedAt?: string;
  lastValidatedAt?: string;
  expiresAt?: string | null;
  statusMessage: string;
}
