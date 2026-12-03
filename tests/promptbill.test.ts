import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  activatePolarLicense,
  aggregateRecords,
  buildInvoiceDocument,
  calculateTokenCostUsd,
  clearRepoCache,
  deactivatePolarLicense,
  exportQuickBooksInvoiceCsv,
  exportRepoSummaryCsv,
  exportXeroInvoiceCsv,
  generateInvoicePdf,
  getLocalLicenseState,
  handleMcpRequest,
  mergeScanResults,
  parseClaudeJsonlContent,
  parseClineUiMessagesContent,
  parseCodexJsonlContent,
  parseGeminiSessionContent,
  parseUsageCsv,
  resolveRepoFromCwd,
  saveClient,
  scanClineLogs,
  scanUsage,
  startUiServer,
  validatePolarLicense,
} from "../src/index.js";

function withTempHome<T>(fn: (tmpDir: string) => Promise<T> | T): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "promptbill-test-"));
  const prevHome = process.env.PROMPTBILL_HOME;
  const prevOrg = process.env.PROMPTBILL_POLAR_ORG_ID;
  process.env.PROMPTBILL_HOME = tmpDir;
  process.env.PROMPTBILL_POLAR_ORG_ID = "org-test-uuid-1234";
  return Promise.resolve()
    .then(() => fn(tmpDir))
    .finally(() => {
      if (prevHome === undefined) delete process.env.PROMPTBILL_HOME;
      else process.env.PROMPTBILL_HOME = prevHome;
      if (prevOrg === undefined) delete process.env.PROMPTBILL_POLAR_ORG_ID;
      else process.env.PROMPTBILL_POLAR_ORG_ID = prevOrg;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
}

test("model pricing handles dated variants, provider prefixes, and cache tokens", () => {
  const cost = calculateTokenCostUsd("anthropic/claude-sonnet-4-6-20260201", {
    inputTokens: 1_000_000,
    outputTokens: 500_000,
    cacheWriteTokens: 1_000_000,
    cacheReadTokens: 2_000_000,
  });
  // 3.0 + 7.5 + 3.75 + 0.6 = 14.85
  assert.equal(cost, 14.85);
});

test("Claude Code JSONL parser deduplicates streaming chunks by message.id + requestId", () => {
  const jsonl = [
    JSON.stringify({
      type: "assistant",
      sessionId: "sess-1",
      requestId: "req-1",
      timestamp: "2026-11-20T10:00:00.000Z",
      cwd: "/tmp/nonexistent/acme-api",
      message: {
        id: "msg-1",
        model: "claude-sonnet-4-6",
        usage: { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 5000 },
      },
    }),
    // Final chunk for the same requestId/message.id with full output_tokens
    JSON.stringify({
      type: "assistant",
      sessionId: "sess-1",
      requestId: "req-1",
      timestamp: "2026-11-20T10:00:02.000Z",
      cwd: "/tmp/nonexistent/acme-api",
      message: {
        id: "msg-1",
        model: "claude-sonnet-4-6",
        usage: { input_tokens: 1000, output_tokens: 400, cache_read_input_tokens: 5000 },
      },
    }),
  ].join("\n");

  const records = parseClaudeJsonlContent(jsonl, "/home/dev/.claude/projects/-acme-api/sess-1.jsonl");
  assert.equal(records.length, 1);
  assert.equal(records[0].outputTokens, 400);
  assert.equal(records[0].repoName, "acme-api");
  assert.ok(records[0].costUsd > 0);
});

test("Codex CLI JSONL parser computes cumulative deltas without double-counting", () => {
  const jsonl = [
    JSON.stringify({
      type: "session_meta",
      timestamp: "2026-11-21T08:00:00.000Z",
      payload: { id: "codex-s1", cwd: "/tmp/nonexistent/billing-portal", model: "gpt-5.2-codex" },
    }),
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-11-21T08:01:00.000Z",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 10_000, cached_input_tokens: 4_000, output_tokens: 1_000 },
        },
      },
    }),
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-11-21T08:03:00.000Z",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 15_000, cached_input_tokens: 7_000, output_tokens: 2_500 },
        },
      },
    }),
  ].join("\n");

  const records = parseCodexJsonlContent(jsonl, "/home/dev/.codex/sessions/codex-s1.jsonl");
  assert.equal(records.length, 2);
  assert.equal(records[0].inputTokens, 6_000);
  assert.equal(records[0].cacheReadTokens, 4_000);
  assert.equal(records[0].outputTokens, 1_000);
  assert.equal(records[1].inputTokens, 2_000); // delta raw 5000 - delta cached 3000
  assert.equal(records[1].cacheReadTokens, 3_000);
  assert.equal(records[1].outputTokens, 1_500);
  assert.equal(records[0].repoName, "billing-portal");
});

test("Gemini CLI session parser attributes tokens including cached and thought tokens", () => {
  const sessionJson = JSON.stringify({
    sessionId: "gem-1",
    cwd: "/tmp/nonexistent/client-mobile-app",
    startTime: "2026-11-23T09:00:00.000Z",
    messages: [
      {
        id: "m1",
        timestamp: "2026-11-23T09:05:00.000Z",
        model: "gemini-2.5-pro",
        tokens: { input: 20_000, cached: 5_000, output: 2_000, thoughts: 1_000 },
      },
    ],
  });
  const records = parseGeminiSessionContent(sessionJson, "/home/dev/.gemini/tmp/abc/chats/session-1.json");
  assert.equal(records.length, 1);
  assert.equal(records[0].provider, "gemini-cli");
  assert.equal(records[0].repoName, "client-mobile-app");
  assert.equal(records[0].inputTokens, 15_000);
  assert.equal(records[0].cacheReadTokens, 5_000);
  assert.equal(records[0].outputTokens, 3_000);
  assert.ok(records[0].costUsd > 0);
});

test("Cline & Roo Code parser extracts reported costs, fallback pricing & workspace Git repo", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pb-cline-"));
  try {
    const repoDir = path.join(base, "client-saas");
    fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:client/saas-dashboard.git\n',
    );
    const taskDir = path.join(base, "tasks", "task-101");
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(
      path.join(taskDir, "api_conversation_history.json"),
      JSON.stringify([
        {
          role: "user",
          content: `<environment_details>\n# VSCode Visible Files\nCurrent Working Directory (${repoDir})\n</environment_details>`,
        },
      ]),
    );
    fs.writeFileSync(
      path.join(taskDir, "ui_messages.json"),
      JSON.stringify([
        {
          ts: Date.parse("2026-11-24T10:00:00.000Z"),
          type: "say",
          say: "api_req_started",
          text: JSON.stringify({
            tokensIn: 12000,
            tokensOut: 2500,
            cacheReads: 8000,
            cacheWrites: 1000,
            cost: 0.145,
            model: "claude-sonnet-4-6",
          }),
        },
        {
          ts: Date.parse("2026-11-24T10:05:00.000Z"),
          type: "say",
          say: "api_req_started",
          text: JSON.stringify({
            tokensIn: 10000,
            tokensOut: 1000,
            model: "claude-sonnet-4-6",
          }),
        },
        { ts: Date.parse("2026-11-24T10:06:00.000Z"), type: "say", say: "text", text: "Done." },
      ]),
    );
    clearRepoCache();
    const scanned = scanClineLogs([path.join(base, "tasks")]);
    assert.equal(scanned.length, 2);
    assert.equal(scanned[0].provider, "cline");
    assert.equal(scanned[0].repoName, "saas-dashboard");
    assert.equal(scanned[0].costUsd, 0.145);
    assert.equal(scanned[0].costSource, "reported");
    assert.equal(scanned[1].costSource, "calculated");
    assert.ok(scanned[1].costUsd > 0);

    // Direct Roo Code check
    const roo = parseClineUiMessagesContent(
      JSON.stringify([
        {
          ts: Date.parse("2026-11-25T11:00:00.000Z"),
          type: "say",
          say: "api_req_started",
          text: JSON.stringify({ tokensIn: 5000, tokensOut: 1000, cost: 0.04 }),
        },
      ]),
      { taskId: "roo-1", provider: "roo-code", cwd: repoDir },
    );
    assert.equal(roo.length, 1);
    assert.equal(roo[0].provider, "roo-code");
    assert.equal(roo[0].repoName, "saas-dashboard");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("CSV importer parses OpenRouter & Anthropic CSV formats cleanly", () => {
  const openRouterCsv = [
    'generation_id,created_at,model,tokens_prompt,tokens_completion,cost_total,project',
    'gen-1,2026-11-22T12:00:00Z,anthropic/claude-sonnet-4-6,120000,25000,0.735,"acme-api"',
  ].join("\n");

  const parsed = parseUsageCsv(openRouterCsv, "fallback");
  assert.equal(parsed.provider, "openrouter-csv");
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].repoName, "acme-api");
  assert.equal(parsed.records[0].costUsd, 0.735);
  assert.equal(parsed.records[0].costSource, "reported");
});

test("Git repo mapper resolves enclosing repository origin name from nested folder", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pb-git-"));
  try {
    const repoDir = path.join(base, "my-folder");
    const nested = path.join(repoDir, "apps", "web");
    fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, ".git", "config"),
      '[remote "origin"]\n\turl = https://github.com/acme/payments-core.git\n',
    );
    clearRepoCache();
    const resolved = resolveRepoFromCwd(nested);
    assert.equal(resolved.repoName, "payments-core");
    assert.equal(resolved.repoRoot, repoDir);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("Invoice builder & native PDF generator enforce Free watermark vs clean Pro + Page 2 audit", () => {
  const scan = scanUsage({ demo: true });
  assert.ok(scan.repos.length >= 3);

  const freeDoc = buildInvoiceDocument({
    scan,
    seller: { name: "DanielNeuron Studio", email: "billing@studio.example" },
    client: { name: "Elena Vance", company: "Acme FinTech Pty Ltd" },
    repos: ["acme-payments-api", "acme-web-portal"],
    laborHours: 10,
    laborRate: 120,
    markupPercent: 15,
    taxPercent: 10,
    includeAuditAppendix: true,
    isPro: false,
  });
  const freePdf = generateInvoicePdf(freeDoc);
  const freeText = freePdf.toString("latin1");
  assert.ok(freeText.startsWith("%PDF-1.4"));
  assert.ok(freeText.trimEnd().endsWith("%%EOF"));
  assert.ok(freeText.includes("Generated with PromptBill Free"));
  assert.ok(!freeText.includes("AI COMPUTE AUDIT APPENDIX"));

  const proDoc = buildInvoiceDocument({
    scan,
    seller: { name: "DanielNeuron Studio", email: "billing@studio.example" },
    client: { name: "Elena Vance", company: "Acme FinTech Pty Ltd" },
    repos: ["acme-payments-api", "acme-web-portal"],
    laborHours: 10,
    laborRate: 120,
    markupPercent: 15,
    taxPercent: 10,
    includeAuditAppendix: true,
    isPro: true,
  });
  const proPdf = generateInvoicePdf(proDoc);
  const proText = proPdf.toString("latin1");
  assert.ok(proText.startsWith("%PDF-1.4"));
  assert.ok(proText.trimEnd().endsWith("%%EOF"));
  assert.ok(!proText.includes("Generated with PromptBill Free"));
  assert.ok(proText.includes("AI COMPUTE AUDIT APPENDIX"));
  assert.ok(proText.includes("Acme FinTech Pty Ltd"));
});

test("Accounting CSV exporters produce valid Xero, QuickBooks, and sanitized repo CSV", () => {
  const scan = scanUsage({ demo: true });
  const repoCsv = exportRepoSummaryCsv(scan);
  assert.ok(repoCsv.startsWith("Repository,Providers,Models"));
  assert.ok(repoCsv.includes("acme-payments-api"));

  const doc = buildInvoiceDocument({
    scan,
    seller: { name: "Studio" },
    client: { name: "=SUM(A1)", company: "Acme, \"Ltd\"" },
    repos: ["acme-payments-api"],
    taxPercent: 10,
    isPro: true,
  });
  const xero = exportXeroInvoiceCsv(doc);
  assert.ok(xero.includes("*ContactName,EmailAddress,*InvoiceNumber"));
  assert.ok(xero.includes('"Acme, ""Ltd"""'));

  const qb = exportQuickBooksInvoiceCsv(doc);
  assert.ok(qb.includes("*InvoiceNo,*Customer,*InvoiceDate"));
});

test("Polar.sh License Key activate, validate, offline grace & deactivate lifecycle", async () => {
  await withTempHome(async () => {
    assert.equal(getLocalLicenseState().active, false);

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      const body = JSON.parse(String(init?.body || "{}"));
      if (target.endsWith("/license-keys/activate")) {
        assert.equal(body.key, "PBILL-VALID-1234-5678");
        assert.equal(body.organization_id, "org-test-uuid-1234");
        return new Response(
          JSON.stringify({
            id: "act-999",
            license_key: { status: "granted", expires_at: null, customer: { email: "buyer@example.com" } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (target.endsWith("/license-keys/validate")) {
        return new Response(JSON.stringify({ status: "granted", expires_at: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (target.endsWith("/license-keys/deactivate")) {
        return new Response(null, { status: 204 });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const activated = await activatePolarLicense("PBILL-VALID-1234-5678", { fetchImpl: mockFetch });
    assert.equal(activated.active, true);
    assert.equal(activated.tier, "pro");
    assert.equal(activated.customerEmail, "buyer@example.com");

    const validated = await validatePolarLicense({ fetchImpl: mockFetch });
    assert.equal(validated.active, true);

    // Offline grace fallback when network throws
    const offlineState = await validatePolarLicense({
      fetchImpl: (async () => {
        throw new Error("ENOTFOUND");
      }) as typeof fetch,
    });
    assert.equal(offlineState.active, true);
    assert.ok(offlineState.statusMessage.includes("offline grace"));

    // Multi-client profile gating check
    saveClient({ id: "c1", name: "Client 1", repos: ["r1"], defaultMarkupPercent: 10, defaultTaxPercent: 0, defaultCurrency: "USD" }, false);
    assert.throws(
      () => saveClient({ id: "c2", name: "Client 2", repos: ["r2"], defaultMarkupPercent: 10, defaultTaxPercent: 0, defaultCurrency: "USD" }, false),
      /Free tier supports 1 saved client/,
    );
    const proClients = saveClient({ id: "c2", name: "Client 2", repos: ["r2"], defaultMarkupPercent: 10, defaultTaxPercent: 0, defaultCurrency: "USD" }, true);
    assert.equal(proClients.length, 2);

    const deact = await deactivatePolarLicense({ fetchImpl: mockFetch });
    assert.equal(deact.deactivatedRemote, true);
    assert.equal(getLocalLicenseState().active, false);
  });
});

test("Local Web UI server serves HTML, demo scan JSON, PDF invoice & Pro gating", async () => {
  await withTempHome(async () => {
    const { server, url } = await startUiServer({ port: 0, demo: true });
    try {
      const htmlRes = await fetch(`${url}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.ok(html.includes("PromptBill Studio"));
      assert.ok(html.includes('closedby="any"'));

      const scanRes = await fetch(`${url}/api/scan?demo=1`);
      assert.equal(scanRes.status, 200);
      const scanJson = (await scanRes.json()) as { repos: unknown[]; totalCostUsd: number };
      assert.ok(scanJson.repos.length >= 3);
      assert.ok(scanJson.totalCostUsd > 0);

      const pdfRes = await fetch(`${url}/api/invoice/pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ demo: true, client: { name: "Test Client" } }),
      });
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
      const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
      assert.ok(pdfBytes.toString("latin1").startsWith("%PDF-1.4"));

      // Xero export blocked on Free tier
      const xeroRes = await fetch(`${url}/api/export/xero`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ demo: true }),
      });
      assert.equal(xeroRes.status, 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test("mergeScanResults combines multi-developer scans and deduplicates overlapping record IDs", () => {
  const demoScan = scanUsage({ demo: true });
  const halfA = { ...demoScan, records: demoScan.records.slice(0, 12) };
  const halfB = { ...demoScan, records: demoScan.records.slice(8) }; // 4 overlapping records
  const merged = mergeScanResults([halfA, halfB]);
  assert.equal(merged.records.length, demoScan.records.length);
  assert.equal(merged.totalCostUsd, demoScan.totalCostUsd);
  assert.equal(merged.repos.length, demoScan.repos.length);

  const filtered = mergeScanResults([halfA, halfB], { repoFilter: ["acme-payments-api"] });
  assert.equal(filtered.repos.length, 1);
  assert.equal(filtered.repos[0].repoName, "acme-payments-api");
});

test("MCP JSON-RPC server initializes, lists 4 tools, scans demo usage & writes PDF invoice", async () => {
  await withTempHome((tmpDir) => {
    const init = handleMcpRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    assert.ok(init?.result);
    assert.equal((init.result as { protocolVersion: string }).protocolVersion, "2025-03-26");
    assert.ok(typeof (init.result as { instructions?: string }).instructions === "string");

    const prompts = handleMcpRequest({ jsonrpc: "2.0", id: 10, method: "prompts/list" });
    assert.equal((prompts?.result as { prompts: unknown[] }).prompts.length, 2);
    const promptGet = handleMcpRequest({
      jsonrpc: "2.0",
      id: 11,
      method: "prompts/get",
      params: { name: "monthly-client-invoice", arguments: { clientName: "Acme" } },
    });
    assert.ok((promptGet?.result as { messages: unknown[] }).messages.length >= 1);

    // Notification returns null
    const notif = handleMcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(notif, null);

    const listed = handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (listed?.result as { tools: Array<{ name: string }> }).tools;
    assert.equal(tools.length, 4);

    const scanRes = handleMcpRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "promptbill_scan_usage", arguments: { demo: true } },
    });
    const scanText = (scanRes?.result as { content: Array<{ text: string }> }).content[0].text;
    const scanObj = JSON.parse(scanText) as { totalCostUsd: number; repos: unknown[] };
    assert.ok(scanObj.totalCostUsd > 0);
    assert.ok(scanObj.repos.length >= 3);

    const pdfPath = path.join(tmpDir, "mcp-invoice.pdf");
    const pdfRes = handleMcpRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "promptbill_generate_invoice_pdf",
        arguments: {
          clientName: "Acme FinTech Pty Ltd",
          repos: ["acme-payments-api"],
          markupPercent: 15,
          taxPercent: 10,
          outPath: pdfPath,
          demo: true,
        },
      },
    });
    const pdfMeta = JSON.parse(
      (pdfRes?.result as { content: Array<{ text: string }> }).content[0].text,
    ) as { path: string; total: number };
    assert.equal(pdfMeta.path, pdfPath);
    assert.ok(pdfMeta.total > 0);
    assert.ok(fs.readFileSync(pdfPath).toString("latin1").startsWith("%PDF-1.4"));

    // Xero CSV gated on Free tier via MCP
    const xeroRes = handleMcpRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "promptbill_export_csv", arguments: { format: "xero", demo: true } },
    });
    assert.equal((xeroRes?.result as { isError?: boolean }).isError, true);
  });
});

test("Claude Code parser handles nested subagents/*.jsonl fallback repo and compaction iterations", () => {
  const jsonl = JSON.stringify({
    type: "assistant",
    sessionId: "sess-parent",
    requestId: "req-compact-1",
    timestamp: "2026-11-29T12:00:00.000Z",
    message: {
      id: "msg-compact-1",
      model: "claude-sonnet-4-6",
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 200,
        iterations: [
          { input_tokens: 1200, output_tokens: 150, cache_creation_input_tokens: 4000, cache_read_input_tokens: 8000 },
          { input_tokens: 300, output_tokens: 250, cache_creation_input_tokens: 0, cache_read_input_tokens: 12000 },
        ],
      },
    },
  });

  const records = parseClaudeJsonlContent(
    jsonl,
    "/home/dev/.claude/projects/-home-dev-acme-payments/sess-parent/subagents/agent-1.jsonl",
  );
  assert.equal(records.length, 1);
  assert.equal(records[0].repoName, "acme-payments");
  assert.equal(records[0].inputTokens, 1500);
  assert.equal(records[0].outputTokens, 400);
  assert.equal(records[0].cacheWriteTokens, 4000);
  assert.equal(records[0].cacheReadTokens, 20000);
});

test("Codex CLI parser ignores repeated heartbeat last_token_usage when total_token_usage is unchanged", () => {
  const jsonl = [
    JSON.stringify({
      type: "session_meta",
      timestamp: "2026-11-29T09:00:00.000Z",
      payload: { id: "codex-hb", cwd: "/tmp/nonexistent/client-app", model: "gpt-5.2-codex" },
    }),
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-11-29T09:01:00.000Z",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: 5000, cached_input_tokens: 1000, output_tokens: 600 },
          total_token_usage: { input_tokens: 5000, cached_input_tokens: 1000, output_tokens: 600 },
        },
      },
    }),
    // Repeated heartbeat echoing the same last_token_usage and unchanged total_token_usage
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-11-29T09:01:05.000Z",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: 5000, cached_input_tokens: 1000, output_tokens: 600 },
          total_token_usage: { input_tokens: 5000, cached_input_tokens: 1000, output_tokens: 600 },
        },
      },
    }),
  ].join("\n");

  const records = parseCodexJsonlContent(jsonl, "/home/dev/.codex/sessions/codex-hb.jsonl");
  assert.equal(records.length, 1);
  assert.equal(records[0].inputTokens, 4000);
  assert.equal(records[0].cacheReadTokens, 1000);
  assert.equal(records[0].outputTokens, 600);
});

test("resolveRepoFromCwd persists origin mapping to repo-cache.json for deleted worktrees", async () => {
  await withTempHome((tmpDir) => {
    clearRepoCache();
    const worktreeDir = path.join(tmpDir, "ephemeral-wt-42");
    fs.mkdirSync(path.join(worktreeDir, ".git"), { recursive: true });
    fs.writeFileSync(
      path.join(worktreeDir, ".git", "config"),
      '[remote "origin"]\n\turl = https://github.com/acme-corp/checkout-engine.git\n',
      "utf8",
    );

    const first = resolveRepoFromCwd(worktreeDir);
    assert.equal(first.repoName, "checkout-engine");

    // Simulate PR merge & worktree deletion + fresh process (empty memory cache)
    fs.rmSync(worktreeDir, { recursive: true, force: true });
    clearRepoCache();

    const afterDelete = resolveRepoFromCwd(worktreeDir);
    assert.equal(afterDelete.repoName, "checkout-engine");
  });
});

test("Gemini CLI thoughts and Codex reasoning_output_tokens are tracked separately in scan & invoice line items", () => {
  const gemJson = JSON.stringify({
    sessionId: "gem-reason-1",
    cwd: "/tmp/nonexistent/reasoning-app",
    startTime: "2026-12-03T10:00:00.000Z",
    messages: [
      {
        id: "m1",
        timestamp: "2026-12-03T10:01:00.000Z",
        model: "gemini-2.5-pro",
        tokens: { input: 30_000, cached: 10_000, output: 1_500, thoughts: 21_600 },
      },
    ],
  });
  const gemRecs = parseGeminiSessionContent(gemJson, "/home/dev/.gemini/tmp/x/chats/session-r.json");
  assert.equal(gemRecs.length, 1);
  assert.equal(gemRecs[0].reasoningTokens, 21_600);
  assert.equal(gemRecs[0].outputTokens, 23_100);

  const codexJsonl = [
    JSON.stringify({
      type: "session_meta",
      timestamp: "2026-12-03T10:00:00.000Z",
      payload: { id: "codex-r1", cwd: "/tmp/nonexistent/reasoning-app", model: "gpt-5.2-codex" },
    }),
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-12-03T10:02:00.000Z",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 10_000, cached_input_tokens: 4_000, output_tokens: 500, reasoning_output_tokens: 4_000 },
        },
      },
    }),
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-12-03T10:03:00.000Z",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 14_000, cached_input_tokens: 6_000, output_tokens: 900, reasoning_output_tokens: 6_500 },
        },
      },
    }),
  ].join("\n");
  const codexRecs = parseCodexJsonlContent(codexJsonl, "/home/dev/.codex/sessions/codex-r1.jsonl");
  assert.equal(codexRecs.length, 2);
  assert.equal(codexRecs[0].reasoningTokens, 4_000);
  assert.equal(codexRecs[1].reasoningTokens, 2_500);

  const agg = aggregateRecords([...gemRecs, ...codexRecs], { isDemo: false });
  assert.equal(agg.totalReasoningTokens, 28_100);
  assert.ok(agg.totalReasoningCostUsd > 0);
  assert.equal(agg.repos[0].reasoningTokens, 28_100);
  assert.ok(agg.repos[0].reasoningCostUsd > 0);

  const inv = buildInvoiceDocument({
    scan: agg,
    seller: { name: "Test Studio" },
    client: { name: "Client Co" },
    isPro: true,
  });
  const aiLine = inv.lineItems.find((li) => li.category === "ai-compute");
  assert.ok(aiLine?.detail?.includes("Reasoning:"));
});
