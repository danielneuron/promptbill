import http from "node:http";
import type { AddressInfo } from "node:net";
import { getPolarConfig } from "../config/polar.js";
import { DEMO_CLIENTS } from "../demo/sample-data.js";
import {
  exportQuickBooksInvoiceCsv,
  exportRepoSummaryCsv,
  exportXeroInvoiceCsv,
} from "../export/accounting.js";
import { buildInvoiceDocument } from "../invoice/builder.js";
import {
  activatePolarLicense,
  deactivatePolarLicense,
  getLocalLicenseState,
} from "../license/polar.js";
import { generateInvoicePdf } from "../pdf/invoice-pdf.js";
import { scanUsage } from "../scanner/scan.js";
import {
  loadClients,
  loadSellerProfile,
  saveClient,
  saveSellerProfile,
} from "../storage/profiles.js";
import type { ClientProfile, SellerProfile } from "../types.js";

function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1_048_576) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve((text ? JSON.parse(text) : {}) as T);
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export function renderDashboardHtml(opts: { demo: boolean; checkoutUrl: string }): string {
  const demoFlag = opts.demo ? "true" : "false";
  const safeCheckoutUrl = opts.checkoutUrl.replace(/"/g, "&quot;");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>PromptBill — Local AI Cost &amp; Client Invoice Studio</title>
  <style>
    :root {
      --bg-light: #f6f8fb;
      --bg-dark: #0b0f17;
      --surface-light: #ffffff;
      --surface-dark: #131926;
      --surface-alt-light: #eef2f7;
      --surface-alt-dark: #1a2234;
      --text-light: #0f172a;
      --text-dark: #e6edf7;
      --muted-light: #475569;
      --muted-dark: #94a3b8;
      --border-light: #dbe3ee;
      --border-dark: #263147;
      --brand-light: #175cd3;
      --brand-dark: #60a5fa;
      --brand-text-light: #ffffff;
      --brand-text-dark: #081226;
      --ok-light: #15803d;
      --ok-dark: #4ade80;
      --err-light: #b91c1c;
      --err-dark: #f87171;
      --err-bg-light: #fef2f2;
      --err-bg-dark: #2c1215;

      --bg: var(--bg-light);
      --surface: var(--surface-light);
      --surface-alt: var(--surface-alt-light);
      --text: var(--text-light);
      --muted: var(--muted-light);
      --border: var(--border-light);
      --brand: var(--brand-light);
      --brand-text: var(--brand-text-light);
      --ok: var(--ok-light);
      --err: var(--err-light);
      --err-bg: var(--err-bg-light);
      --scrollbar-thumb: #94a3b8;
      --scrollbar-track: #e2e8f0;

      @media (prefers-color-scheme: dark) {
        --bg: var(--bg-dark);
        --surface: var(--surface-dark);
        --surface-alt: var(--surface-alt-dark);
        --text: var(--text-dark);
        --muted: var(--muted-dark);
        --border: var(--border-dark);
        --brand: var(--brand-dark);
        --brand-text: var(--brand-text-dark);
        --ok: var(--ok-dark);
        --err: var(--err-dark);
        --err-bg: var(--err-bg-dark);
        --scrollbar-thumb: #475569;
        --scrollbar-track: #1e293b;
      }

      @supports (color: light-dark(white, black)) {
        --bg: light-dark(var(--bg-light), var(--bg-dark));
        --surface: light-dark(var(--surface-light), var(--surface-dark));
        --surface-alt: light-dark(var(--surface-alt-light), var(--surface-alt-dark));
        --text: light-dark(var(--text-light), var(--text-dark));
        --muted: light-dark(var(--muted-light), var(--muted-dark));
        --border: light-dark(var(--border-light), var(--border-dark));
        --brand: light-dark(var(--brand-light), var(--brand-dark));
        --brand-text: light-dark(var(--brand-text-light), var(--brand-text-dark));
        --ok: light-dark(var(--ok-light), var(--ok-dark));
        --err: light-dark(var(--err-light), var(--err-dark));
        --err-bg: light-dark(var(--err-bg-light), var(--err-bg-dark));
        --scrollbar-thumb: light-dark(#94a3b8, #475569);
        --scrollbar-track: light-dark(#e2e8f0, #1e293b);
      }

      color-scheme: light dark;
      accent-color: var(--brand);
      scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
    }

    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .wrap { max-width: 1140px; margin: 0 auto; padding: 24px 18px 64px; }
    header {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
      gap: 12px; margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid var(--border);
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand h1 { margin: 0; font-size: 1.25rem; letter-spacing: -0.02em; }
    .badge {
      display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px;
      font-size: 0.78rem; font-weight: 600; background: var(--surface-alt); border: 1px solid var(--border);
    }
    .badge.pro { background: color-mix(in srgb, var(--ok) 18%, var(--surface)); color: var(--ok); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    button, .btn-link {
      font: inherit; font-size: 0.9rem; font-weight: 600; padding: 8px 14px; border-radius: 8px;
      border: 1px solid var(--border); background: var(--surface); color: var(--text);
      cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 6px;
    }
    button.primary, .btn-link.primary { background: var(--brand); color: var(--brand-text); border-color: var(--brand); }
    button:hover, .btn-link:hover { opacity: 0.92; }

    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-bottom: 22px; }
    .card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px;
    }
    .kpi-label { font-size: 0.8rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-val { font-size: 1.65rem; font-weight: 700; margin-top: 4px; letter-spacing: -0.02em; }

    .grid-2 { display: grid; grid-template-columns: 1.2fr 1fr; gap: 18px; align-items: start; }
    @media (max-width: 900px) { .grid-2 { grid-template-columns: 1fr; } }

    h2 { margin: 0 0 12px; font-size: 1.05rem; }
    .muted { color: var(--muted); font-size: 0.875rem; }

    /* Responsive table pattern */
    .table-wrapper {
      overflow: auto; max-inline-size: 100%; max-block-size: min(460px, 65vh);
      container-type: inline-size; border: 1px solid var(--border); border-radius: 10px;
    }
    @supports not (scrollbar-color: auto) {
      .table-wrapper { scrollbar-width: auto; }
      .table-wrapper::-webkit-scrollbar { width: 10px; height: 10px; }
      .table-wrapper::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); }
      .table-wrapper::-webkit-scrollbar-track { background: var(--scrollbar-track); }
    }
    table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 0.9rem; }
    caption { text-align: left; padding: 10px 12px; font-weight: 600; color: var(--muted); font-size: 0.82rem; }
    thead { position: sticky; inset-block-start: 0; z-index: 2; background: var(--surface-alt); }
    th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); white-space: nowrap; }
    tbody th { position: sticky; inset-inline-start: 0; z-index: 1; background: var(--surface); font-weight: 600; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }

    @container (width < 560px) {
      table, thead, tbody, tr, th, td { display: block; }
      thead { display: none; }
      tr { margin-block-end: 12px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
      tbody th { position: sticky; inset-block-start: 0; z-index: 2; background: var(--surface-alt); }
      td { display: flex; justify-content: space-between; gap: 12px; white-space: normal; }
      table { --label-2: "Sessions"; --label-3: "Tokens"; --label-4: "Cost (USD)"; --label-5: "Include"; }
      td:nth-child(2)::before { content: var(--label-2) ": "; font-weight: 600; color: var(--muted); }
      td:nth-child(3)::before { content: var(--label-3) ": "; font-weight: 600; color: var(--muted); }
      td:nth-child(4)::before { content: var(--label-4) ": "; font-weight: 600; color: var(--muted); }
      td:nth-child(5)::before { content: var(--label-5) ": "; font-weight: 600; color: var(--muted); }
    }

    /* Accessible form validation after interaction */
    .field { margin-bottom: 12px; }
    label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 3px; }
    .hint { display: block; font-size: 0.78rem; color: var(--muted); margin-bottom: 4px; }
    input, select, textarea {
      width: 100%; font: inherit; font-size: 0.9rem; padding: 8px 10px;
      border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text);
    }
    .row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .error-msg { display: none; color: var(--err); font-size: 0.8rem; margin-top: 4px; }
    :is(:user-invalid, .user-invalid-fallback) { border-color: var(--err); background: var(--err-bg); }
    :is(:user-invalid, .user-invalid-fallback) + .error-msg { display: block; }
    :is(:user-valid, .user-valid-fallback) { border-color: var(--ok); }

    .preview-box {
      margin-top: 14px; padding: 14px; border-radius: 10px; background: var(--surface-alt);
      border: 1px solid var(--border); font-size: 0.88rem;
    }
    .preview-row { display: flex; justify-content: space-between; padding: 4px 0; }
    .preview-total {
      display: flex; justify-content: space-between; margin-top: 8px; padding-top: 8px;
      border-top: 1px solid var(--border); font-size: 1.05rem; font-weight: 700;
    }
    .btn-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }

    dialog {
      max-width: 460px; width: calc(100% - 24px); border: 1px solid var(--border);
      border-radius: 14px; background: var(--surface); color: var(--text); padding: 20px;
    }
    dialog::backdrop { background: rgba(0, 0, 0, 0.55); backdrop-filter: blur(2px); }
    .dialog-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }

    .visually-hidden:where(:not(:focus-within, :active)) {
      position: absolute !important; clip-path: inset(50%) !important; overflow: hidden !important;
      width: 1px !important; height: 1px !important; margin: -1px !important; padding: 0 !important;
      border: 0 !important; white-space: nowrap !important;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">
        <h1>PromptBill Studio</h1>
        <span id="tierBadge" class="badge">Free Tier</span>
        <span id="modeBadge" class="badge" style="display:none">Demo Data</span>
      </div>
      <div class="actions">
        <button type="button" id="refreshBtn">Rescan Local Logs</button>
        <button type="button" id="licenseBtn">Activate Pro Key</button>
        <a class="btn-link primary" id="buyLink" href="${safeCheckoutUrl}" target="_blank" rel="noopener">Unlock Pro ($19 once)</a>
      </div>
    </header>

    <section class="kpis" aria-label="Spend summary">
      <div class="card"><div class="kpi-label">Total AI Spend</div><div class="kpi-val" id="kpiCost">$0.00</div></div>
      <div class="card"><div class="kpi-label">Repositories</div><div class="kpi-val" id="kpiRepos">0</div></div>
      <div class="card"><div class="kpi-label">Sessions</div><div class="kpi-val" id="kpiSessions">0</div></div>
      <div class="card"><div class="kpi-label">Total Tokens</div><div class="kpi-val" id="kpiTokens">0</div></div>
    </section>

    <div class="grid-2">
      <section class="card">
        <h2>Spend by Git Repository</h2>
        <p class="muted">100% local scan (Claude Code, Codex CLI &amp; imported CSVs). Select repositories to include on your client invoice.</p>
        <div tabindex="0" role="region" aria-labelledby="repo-table-caption" class="table-wrapper">
          <table>
            <caption id="repo-table-caption">AI coding usage attributed by repository</caption>
            <thead>
              <tr>
                <th scope="col">Repository</th>
                <th scope="col" class="num">Sessions</th>
                <th scope="col" class="num">Tokens</th>
                <th scope="col" class="num">Cost (USD)</th>
                <th scope="col" class="num">Bill</th>
              </tr>
            </thead>
            <tbody id="repoRows"></tbody>
          </table>
        </div>
        <div id="warnBox" class="muted" style="margin-top:10px"></div>
      </section>

      <section class="card">
        <h2>Client Invoice Builder</h2>
        <form id="invoiceForm" novalidate>
          <div class="field">
            <label for="sellerName">Your Studio / Name</label>
            <span id="seller-hint" class="hint">Appears in the invoice header</span>
            <input id="sellerName" name="sellerName" required aria-describedby="seller-hint" data-error="seller-err">
            <div id="seller-err" class="error-msg"><span role="img" aria-label="Error">❌</span> Please enter your name or studio name.</div>
          </div>
          <div class="field">
            <label for="clientName">Client Name / Company</label>
            <span id="client-hint" class="hint">Recipient shown under Bill To</span>
            <input id="clientName" name="clientName" required placeholder="Acme FinTech Pty Ltd" aria-describedby="client-hint" data-error="client-err">
            <div id="client-err" class="error-msg"><span role="img" aria-label="Error">❌</span> Please enter a client name.</div>
          </div>
          <div class="field">
            <label for="clientEmail">Client Billing Email (optional)</label>
            <span id="email-hint" class="hint">Format: billing@client.com</span>
            <input id="clientEmail" name="clientEmail" type="email" autocomplete="email" placeholder="ap@client.com" aria-describedby="email-hint" data-error="email-err">
            <div id="email-err" class="error-msg"><span role="img" aria-label="Error">❌</span> Enter a valid email like billing@client.com.</div>
          </div>
          <div class="row-2">
            <div class="field">
              <label for="laborHours">Engineering Hours</label>
              <input id="laborHours" type="number" min="0" step="0.5" value="0">
            </div>
            <div class="field">
              <label for="laborRate">Hourly Rate</label>
              <input id="laborRate" type="number" min="0" step="5" value="125">
            </div>
          </div>
          <div class="row-2">
            <div class="field">
              <label for="markupPercent">AI Pass-Through Markup (%)</label>
              <input id="markupPercent" type="number" min="0" max="200" step="1" value="15">
            </div>
            <div class="field">
              <label for="taxPercent">Tax / GST (%)</label>
              <input id="taxPercent" type="number" min="0" max="50" step="0.5" value="10">
            </div>
          </div>
          <div class="row-2">
            <div class="field">
              <label for="currency">Currency</label>
              <select id="currency">
                <option value="USD">USD ($)</option>
                <option value="AUD">AUD (A$)</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
              </select>
            </div>
            <div class="field">
              <label for="fxRate">FX Rate (from USD)</label>
              <input id="fxRate" type="number" min="0.01" step="0.01" value="1.00">
            </div>
          </div>
          <div class="field">
            <label><input id="auditCheck" type="checkbox" style="width:auto;margin-right:6px"> Include Sanitized AI Audit Appendix (Pro)</label>
          </div>
          <div class="preview-box" aria-live="polite">
            <div class="preview-row"><span>Selected AI Compute</span><strong id="prevAi">$0.00</strong></div>
            <div class="preview-row"><span>Markup</span><span id="prevMarkup">$0.00</span></div>
            <div class="preview-row"><span>Engineering Labor</span><span id="prevLabor">$0.00</span></div>
            <div class="preview-row"><span>Tax / GST</span><span id="prevTax">$0.00</span></div>
            <div class="preview-total"><span>Invoice Total</span><span id="prevTotal">$0.00</span></div>
          </div>
          <div class="btn-row">
            <button type="submit" class="primary">Download PDF Invoice</button>
            <button type="button" id="xeroBtn">Export Xero CSV (Pro)</button>
            <button type="button" id="qbBtn">Export QuickBooks CSV (Pro)</button>
            <button type="button" id="csvBtn">Export Repo CSV</button>
          </div>
          <div id="statusMsg" class="muted" style="margin-top:10px"></div>
        </form>
      </section>
    </div>
  </div>

  <dialog id="licenseDialog" closedby="any" aria-labelledby="licenseDialogTitle">
    <div class="dialog-head">
      <h2 id="licenseDialogTitle" style="margin:0">PromptBill Pro License</h2>
      <button type="button" id="closeLicenseBtn" aria-label="Close dialog">Close</button>
    </div>
    <p class="muted" id="licCurrentStatus">Activate your Polar.sh license key to remove the PDF watermark and unlock Xero/QuickBooks exports &amp; audit appendices.</p>
    <form id="licenseForm">
      <div class="field">
        <label for="licenseKeyInput">Polar.sh License Key</label>
        <span id="key-hint" class="hint">Format: PBILL-XXXX-XXXX-XXXX</span>
        <input id="licenseKeyInput" required placeholder="PBILL-..." aria-describedby="key-hint" data-error="key-err">
        <div id="key-err" class="error-msg"><span role="img" aria-label="Error">❌</span> Please paste your Polar.sh license key.</div>
      </div>
      <div class="btn-row">
        <button type="submit" class="primary">Activate Key</button>
        <button type="button" id="deactivateBtn">Deactivate</button>
      </div>
      <div id="licActionMsg" class="muted" style="margin-top:10px"></div>
    </form>
  </dialog>

  <script>
    const IS_DEMO = ${demoFlag};
    let scanData = null;
    let licenseState = { active: false, tier: "free" };
    const selectedRepos = new Set();

    // Light-dismiss fallback for browsers without <dialog closedby> support
    const licDialog = document.getElementById("licenseDialog");
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      licDialog.addEventListener("click", (event) => {
        if (event.target !== licDialog) return;
        const rect = licDialog.getBoundingClientRect();
        const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height
          && rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
        if (!inside) licDialog.close();
      });
    }

    // Consistent ARIA sync for :user-invalid
    const announcer = document.createElement("div");
    announcer.setAttribute("aria-live", "polite");
    announcer.className = "visually-hidden";
    document.body.append(announcer);
    const linkError = (el, shown) => {
      const errorId = el.dataset.error;
      if (!errorId) return;
      const ids = (el.getAttribute("aria-describedby") || "").split(/\\s+/).filter((id) => id && id !== errorId);
      if (shown) ids.push(errorId);
      if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
      else el.removeAttribute("aria-describedby");
    };
    const syncAria = (el, announce = false) => {
      if (!el?.matches?.("input, select, textarea")) return;
      const invalid = el.matches(":user-invalid") || el.classList.contains("user-invalid-fallback");
      el.setAttribute("aria-invalid", invalid ? "true" : "false");
      linkError(el, invalid);
      if (invalid && announce && el.dataset.error) {
        const node = document.getElementById(el.dataset.error);
        if (node) announcer.textContent = node.textContent.trim();
      }
    };
    document.querySelectorAll("input, select, textarea").forEach((el) => el.setAttribute("aria-invalid", "false"));
    document.addEventListener("blur", (e) => syncAria(e.target, true), true);
    document.addEventListener("input", (e) => syncAria(e.target, false));

    function fmtNum(n) { return Number(n || 0).toLocaleString("en-US"); }
    function fmtUsd(n) { return "$" + Number(n || 0).toFixed(2); }

    function updatePreview() {
      if (!scanData) return;
      const fx = Math.max(0.01, Number(document.getElementById("fxRate").value) || 1);
      const markupPct = Math.max(0, Number(document.getElementById("markupPercent").value) || 0);
      const taxPct = Math.max(0, Number(document.getElementById("taxPercent").value) || 0);
      const hrs = Math.max(0, Number(document.getElementById("laborHours").value) || 0);
      const rate = Math.max(0, Number(document.getElementById("laborRate").value) || 0);
      const cur = document.getElementById("currency").value;
      const sym = cur === "AUD" ? "A$" : cur === "EUR" ? "EUR " : cur === "GBP" ? "GBP " : "$";

      let aiUsd = 0;
      for (const r of scanData.repos) {
        if (selectedRepos.has(r.repoName)) aiUsd += r.costUsd;
      }
      const ai = aiUsd * fx;
      const markup = (ai * markupPct) / 100;
      const labor = hrs * rate;
      const sub = ai + markup + labor;
      const tax = (sub * taxPct) / 100;
      const total = sub + tax;

      document.getElementById("prevAi").textContent = sym + ai.toFixed(2);
      document.getElementById("prevMarkup").textContent = sym + markup.toFixed(2);
      document.getElementById("prevLabor").textContent = sym + labor.toFixed(2);
      document.getElementById("prevTax").textContent = sym + tax.toFixed(2);
      document.getElementById("prevTotal").textContent = sym + total.toFixed(2);
    }

    function renderScan() {
      document.getElementById("kpiCost").textContent = fmtUsd(scanData.totalCostUsd);
      document.getElementById("kpiRepos").textContent = fmtNum(scanData.repos.length);
      document.getElementById("kpiSessions").textContent = fmtNum(scanData.totalSessions);
      document.getElementById("kpiTokens").textContent = fmtNum(scanData.totalTokens);
      if (scanData.isDemo) document.getElementById("modeBadge").style.display = "inline-flex";
      document.getElementById("warnBox").textContent = (scanData.warnings || []).join(" ");

      const tbody = document.getElementById("repoRows");
      tbody.innerHTML = "";
      selectedRepos.clear();
      for (const r of scanData.repos) {
        selectedRepos.add(r.repoName);
        const tr = document.createElement("tr");
        const th = document.createElement("th");
        th.scope = "row";
        th.textContent = r.repoName;
        const tdSess = document.createElement("td");
        tdSess.className = "num";
        tdSess.textContent = String(r.sessions);
        const tdTok = document.createElement("td");
        tdTok.className = "num";
        tdTok.textContent = fmtNum(r.totalTokens);
        const tdCost = document.createElement("td");
        tdCost.className = "num";
        tdCost.textContent = fmtUsd(r.costUsd);
        const tdSel = document.createElement("td");
        tdSel.className = "num";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = true;
        cb.style.width = "auto";
        cb.setAttribute("aria-label", "Include " + r.repoName);
        cb.addEventListener("change", () => {
          if (cb.checked) selectedRepos.add(r.repoName);
          else selectedRepos.delete(r.repoName);
          updatePreview();
        });
        tdSel.appendChild(cb);
        tr.append(th, tdSess, tdTok, tdCost, tdSel);
        tbody.appendChild(tr);
      }
      updatePreview();
    }

    function renderLicense() {
      const badge = document.getElementById("tierBadge");
      badge.textContent = licenseState.active ? "Pro Active" : "Free Tier";
      badge.className = licenseState.active ? "badge pro" : "badge";
      document.getElementById("licCurrentStatus").textContent = licenseState.statusMessage || "";
      document.getElementById("buyLink").style.display = licenseState.active ? "none" : "inline-flex";
    }

    async function loadAll() {
      const [sRes, stRes] = await Promise.all([
        fetch("/api/scan?demo=" + (IS_DEMO ? "1" : "0")),
        fetch("/api/state"),
      ]);
      scanData = await sRes.json();
      const state = await stRes.json();
      licenseState = state.license;
      document.getElementById("sellerName").value = state.seller.name || "Independent Software Studio";
      if (!document.getElementById("clientName").value && state.clients[0]) {
        document.getElementById("clientName").value = state.clients[0].company || state.clients[0].name;
        document.getElementById("clientEmail").value = state.clients[0].email || "";
      }
      renderLicense();
      renderScan();
    }

    function gatherInvoicePayload() {
      return {
        demo: IS_DEMO,
        seller: { name: document.getElementById("sellerName").value.trim() },
        client: {
          name: document.getElementById("clientName").value.trim(),
          email: document.getElementById("clientEmail").value.trim() || undefined,
        },
        repos: Array.from(selectedRepos),
        laborHours: Number(document.getElementById("laborHours").value) || 0,
        laborRate: Number(document.getElementById("laborRate").value) || 0,
        markupPercent: Number(document.getElementById("markupPercent").value) || 0,
        taxPercent: Number(document.getElementById("taxPercent").value) || 0,
        currency: document.getElementById("currency").value,
        exchangeRate: Number(document.getElementById("fxRate").value) || 1,
        includeAuditAppendix: document.getElementById("auditCheck").checked,
      };
    }

    async function downloadPost(url, payload, filename) {
      const msg = document.getElementById("statusMsg");
      msg.textContent = "Generating...";
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Export failed" }));
        msg.textContent = err.error || "Export failed";
        return;
      }
      const blob = await res.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
      msg.textContent = "Downloaded " + filename;
    }

    document.getElementById("invoiceForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!e.target.checkValidity()) {
        e.target.querySelectorAll("input").forEach((el) => {
          if (!el.validity.valid) el.classList.add("user-invalid-fallback");
          syncAria(el, true);
        });
        e.target.querySelector(":invalid")?.focus();
        return;
      }
      await downloadPost("/api/invoice/pdf", gatherInvoicePayload(), "promptbill-invoice.pdf");
    });

    document.getElementById("xeroBtn").addEventListener("click", () =>
      downloadPost("/api/export/xero", gatherInvoicePayload(), "promptbill-xero.csv"),
    );
    document.getElementById("qbBtn").addEventListener("click", () =>
      downloadPost("/api/export/quickbooks", gatherInvoicePayload(), "promptbill-quickbooks.csv"),
    );
    document.getElementById("csvBtn").addEventListener("click", () =>
      downloadPost("/api/export/csv", { demo: IS_DEMO }, "promptbill-repos.csv"),
    );

    ["laborHours", "laborRate", "markupPercent", "taxPercent", "currency", "fxRate"].forEach((id) => {
      document.getElementById(id).addEventListener("input", updatePreview);
      document.getElementById(id).addEventListener("change", updatePreview);
    });
    document.getElementById("refreshBtn").addEventListener("click", loadAll);
    document.getElementById("licenseBtn").addEventListener("click", () => licDialog.showModal());
    document.getElementById("closeLicenseBtn").addEventListener("click", () => licDialog.close());

    document.getElementById("licenseForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const key = document.getElementById("licenseKeyInput").value.trim();
      const out = document.getElementById("licActionMsg");
      out.textContent = "Validating with Polar.sh...";
      const res = await fetch("/api/license/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key }),
      });
      const data = await res.json();
      if (!res.ok) {
        out.textContent = data.error || "Activation failed";
        return;
      }
      licenseState = data;
      renderLicense();
      out.textContent = "PromptBill Pro activated!";
    });

    document.getElementById("deactivateBtn").addEventListener("click", async () => {
      const res = await fetch("/api/license/deactivate", { method: "POST" });
      const data = await res.json();
      document.getElementById("licActionMsg").textContent = data.message || "Deactivated";
      await loadAll();
    });

    loadAll();
  </script>
</body>
</html>`;
}

export function createUiServer(opts?: { demo?: boolean }): http.Server {
  const defaultDemo = Boolean(opts?.demo);
  const polarCfg = getPolarConfig();

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = url.pathname;
      const method = req.method || "GET";

      if (method === "GET" && pathname === "/") {
        const html = renderDashboardHtml({
          demo: defaultDemo,
          checkoutUrl: polarCfg.checkoutUrl,
        });
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (method === "GET" && pathname === "/api/state") {
        const license = getLocalLicenseState();
        const seller = loadSellerProfile();
        const clients = defaultDemo && loadClients().length === 0 ? DEMO_CLIENTS : loadClients();
        sendJson(res, 200, { license, seller, clients, polar: polarCfg });
        return;
      }

      if (method === "GET" && pathname === "/api/scan") {
        const demo = url.searchParams.get("demo") === "1" || defaultDemo;
        const days = url.searchParams.get("days")
          ? Number(url.searchParams.get("days"))
          : undefined;
        const scan = scanUsage({ demo, days });
        sendJson(res, 200, scan);
        return;
      }

      if (method === "POST" && pathname === "/api/seller") {
        const body = await readJsonBody<SellerProfile>(req);
        const saved = saveSellerProfile(body);
        sendJson(res, 200, saved);
        return;
      }

      if (method === "POST" && pathname === "/api/clients") {
        const body = await readJsonBody<ClientProfile>(req);
        const license = getLocalLicenseState();
        const clients = saveClient(body, license.active);
        sendJson(res, 200, { clients });
        return;
      }

      if (method === "POST" && pathname === "/api/invoice/pdf") {
        const body = await readJsonBody<{
          demo?: boolean;
          seller?: Partial<SellerProfile>;
          client?: { name?: string; company?: string; email?: string; address?: string };
          repos?: string[];
          laborHours?: number;
          laborRate?: number;
          markupPercent?: number;
          taxPercent?: number;
          currency?: "USD" | "AUD" | "EUR" | "GBP";
          exchangeRate?: number;
          includeAuditAppendix?: boolean;
          notes?: string;
        }>(req);

        const license = getLocalLicenseState();
        const scan = scanUsage({ demo: body.demo ?? defaultDemo });
        const seller = { ...loadSellerProfile(), ...body.seller };
        const doc = buildInvoiceDocument({
          scan,
          seller,
          client: {
            name: body.client?.name || "Client",
            company: body.client?.company,
            email: body.client?.email,
            address: body.client?.address,
          },
          repos: body.repos,
          laborHours: body.laborHours,
          laborRate: body.laborRate,
          markupPercent: body.markupPercent,
          taxPercent: body.taxPercent,
          currency: body.currency,
          exchangeRate: body.exchangeRate,
          includeAuditAppendix: body.includeAuditAppendix,
          notes: body.notes,
          isPro: license.active,
        });
        const pdf = generateInvoicePdf(doc);
        res.writeHead(200, {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${doc.invoiceNumber}.pdf"`,
        });
        res.end(pdf);
        return;
      }

      if (method === "POST" && pathname === "/api/export/csv") {
        const body = await readJsonBody<{ demo?: boolean }>(req);
        const scan = scanUsage({ demo: body.demo ?? defaultDemo });
        const csv = exportRepoSummaryCsv(scan);
        res.writeHead(200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="promptbill-repos.csv"',
        });
        res.end(csv);
        return;
      }

      if (method === "POST" && (pathname === "/api/export/xero" || pathname === "/api/export/quickbooks")) {
        const license = getLocalLicenseState();
        if (!license.active) {
          sendJson(res, 403, {
            error: `Xero & QuickBooks accounting exports require PromptBill Pro ($19 one-time). Unlock at ${polarCfg.checkoutUrl}`,
          });
          return;
        }
        const body = await readJsonBody<{
          demo?: boolean;
          seller?: Partial<SellerProfile>;
          client?: { name?: string; company?: string; email?: string };
          repos?: string[];
          laborHours?: number;
          laborRate?: number;
          markupPercent?: number;
          taxPercent?: number;
          currency?: "USD" | "AUD" | "EUR" | "GBP";
          exchangeRate?: number;
        }>(req);
        const scan = scanUsage({ demo: body.demo ?? defaultDemo });
        const doc = buildInvoiceDocument({
          scan,
          seller: { ...loadSellerProfile(), ...body.seller },
          client: {
            name: body.client?.name || "Client",
            company: body.client?.company,
            email: body.client?.email,
          },
          repos: body.repos,
          laborHours: body.laborHours,
          laborRate: body.laborRate,
          markupPercent: body.markupPercent,
          taxPercent: body.taxPercent,
          currency: body.currency,
          exchangeRate: body.exchangeRate,
          isPro: true,
        });
        const csv =
          pathname === "/api/export/xero"
            ? exportXeroInvoiceCsv(doc)
            : exportQuickBooksInvoiceCsv(doc);
        res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8" });
        res.end(csv);
        return;
      }

      if (method === "POST" && pathname === "/api/license/activate") {
        const body = await readJsonBody<{ key?: string }>(req);
        const state = await activatePolarLicense(body.key || "");
        sendJson(res, 200, state);
        return;
      }

      if (method === "POST" && pathname === "/api/license/deactivate") {
        const result = await deactivatePolarLicense();
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Internal server error";
      sendJson(res, 400, { error: message });
    }
  });
}

export async function startUiServer(opts?: {
  port?: number;
  demo?: boolean;
}): Promise<{ server: http.Server; url: string }> {
  const server = createUiServer({ demo: opts?.demo });
  const port = opts?.port ?? 4319;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${addr.port}` };
}
