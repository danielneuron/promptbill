import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getPolarConfig } from "../config/polar.js";
import { getConfigDir } from "../pricing/models.js";
import type { LicenseState } from "../types.js";

const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

interface StoredLicense {
  key: string;
  activationId: string;
  organizationId: string;
  label: string;
  customerEmail?: string;
  activatedAt: string;
  lastValidatedAt: string;
  expiresAt?: string | null;
}

export type FetchLike = typeof globalThis.fetch;

export function getLicenseFilePath(): string {
  return path.join(getConfigDir(), "license.json");
}

function readStoredLicense(): StoredLicense | null {
  const file = getLicenseFilePath();
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as StoredLicense;
    if (parsed && typeof parsed.key === "string" && typeof parsed.activationId === "string") {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeStoredLicense(lic: StoredLicense): void {
  const dir = getConfigDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(getLicenseFilePath(), JSON.stringify(lic, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
}

function deleteStoredLicense(): void {
  const file = getLicenseFilePath();
  if (fs.existsSync(file)) {
    fs.unlinkSync(file);
  }
}

export function getLocalLicenseState(): LicenseState {
  const stored = readStoredLicense();
  if (!stored) {
    return {
      active: false,
      tier: "free",
      statusMessage: "Free tier (MIT open-source core). Activate a PromptBill Pro key to unlock unwatermarked PDFs, multi-client profiles & Xero/QuickBooks exports.",
    };
  }
  if (stored.expiresAt && Date.parse(stored.expiresAt) < Date.now()) {
    return {
      active: false,
      tier: "free",
      key: maskKey(stored.key),
      expiresAt: stored.expiresAt,
      statusMessage: "Stored license key has expired.",
    };
  }
  return {
    active: true,
    tier: "pro",
    key: maskKey(stored.key),
    activationId: stored.activationId,
    organizationId: stored.organizationId,
    customerEmail: stored.customerEmail,
    label: stored.label,
    activatedAt: stored.activatedAt,
    lastValidatedAt: stored.lastValidatedAt,
    expiresAt: stored.expiresAt ?? null,
    statusMessage: "PromptBill Pro active.",
  };
}

export function maskKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 10) return "****";
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
}

/**
 * Activates a license key directly against Polar.sh's public Customer Portal API.
 * Endpoint: POST /v1/customer-portal/license-keys/activate
 */
export async function activatePolarLicense(
  rawKey: string,
  opts?: {
    organizationId?: string;
    label?: string;
    fetchImpl?: FetchLike;
  },
): Promise<LicenseState> {
  const key = rawKey.trim();
  if (!key) {
    throw new Error("License key cannot be empty.");
  }

  const cfg = getPolarConfig();
  const organizationId = opts?.organizationId || cfg.organizationId;
  if (!organizationId || organizationId.includes("PENDING")) {
    throw new Error(
      "Polar organization ID is not configured yet. Set PROMPTBILL_POLAR_ORG_ID or update src/config/polar.ts.",
    );
  }

  const label = opts?.label || `promptbill-${os.hostname()}`;
  const fetchFn = opts?.fetchImpl ?? globalThis.fetch;

  const res = await fetchFn(`${cfg.apiBase}/v1/customer-portal/license-keys/activate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      key,
      organization_id: organizationId,
      label,
      meta: { app: "promptbill", platform: process.platform },
    }),
  });

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { detail?: unknown; error?: string };
      if (typeof errJson.detail === "string") detail = errJson.detail;
      else if (typeof errJson.error === "string") detail = errJson.error;
    } catch {
      // ignore parse failure
    }
    throw new Error(`License activation failed: ${detail}`);
  }

  const data = (await res.json()) as {
    id: string;
    license_key?: {
      status?: string;
      expires_at?: string | null;
      customer?: { email?: string };
    };
  };

  if (data.license_key?.status && data.license_key.status !== "granted") {
    throw new Error(`License key status is "${data.license_key.status}", not granted.`);
  }

  const nowIso = new Date().toISOString();
  const stored: StoredLicense = {
    key,
    activationId: data.id,
    organizationId,
    label,
    customerEmail: data.license_key?.customer?.email,
    activatedAt: nowIso,
    lastValidatedAt: nowIso,
    expiresAt: data.license_key?.expires_at ?? null,
  };
  writeStoredLicense(stored);
  return getLocalLicenseState();
}

/**
 * Validates the currently stored license key against Polar.sh, falling back to a 7-day
 * offline grace window if the machine is offline.
 * Endpoint: POST /v1/customer-portal/license-keys/validate
 */
export async function validatePolarLicense(opts?: {
  fetchImpl?: FetchLike;
}): Promise<LicenseState> {
  const stored = readStoredLicense();
  if (!stored) return getLocalLicenseState();

  const cfg = getPolarConfig();
  const fetchFn = opts?.fetchImpl ?? globalThis.fetch;

  try {
    const res = await fetchFn(`${cfg.apiBase}/v1/customer-portal/license-keys/validate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        key: stored.key,
        organization_id: stored.organizationId,
        activation_id: stored.activationId,
      }),
    });

    if (!res.ok) {
      if (res.status === 404 || res.status === 400 || res.status === 422) {
        return {
          active: false,
          tier: "free",
          key: maskKey(stored.key),
          statusMessage: `License key is no longer valid (HTTP ${res.status}).`,
        };
      }
      throw new Error(`Transient HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      status?: string;
      expires_at?: string | null;
    };

    if (data.status && data.status !== "granted") {
      return {
        active: false,
        tier: "free",
        key: maskKey(stored.key),
        statusMessage: `License key status is "${data.status}".`,
      };
    }

    stored.lastValidatedAt = new Date().toISOString();
    if (data.expires_at !== undefined) stored.expiresAt = data.expires_at;
    writeStoredLicense(stored);
    return getLocalLicenseState();
  } catch {
    // Offline grace period check
    const lastOk = Date.parse(stored.lastValidatedAt || stored.activatedAt);
    if (!Number.isNaN(lastOk) && Date.now() - lastOk <= OFFLINE_GRACE_MS) {
      return {
        ...getLocalLicenseState(),
        statusMessage: "PromptBill Pro active (offline grace mode).",
      };
    }
    return {
      active: false,
      tier: "free",
      key: maskKey(stored.key),
      statusMessage: "Offline grace period exceeded; reconnect to internet to re-validate license.",
    };
  }
}

/**
 * Deactivates the current machine activation on Polar.sh and removes the local license file.
 * Endpoint: POST /v1/customer-portal/license-keys/deactivate
 */
export async function deactivatePolarLicense(opts?: {
  fetchImpl?: FetchLike;
}): Promise<{ deactivatedRemote: boolean; message: string }> {
  const stored = readStoredLicense();
  if (!stored) {
    return { deactivatedRemote: false, message: "No active license found on this machine." };
  }

  const cfg = getPolarConfig();
  const fetchFn = opts?.fetchImpl ?? globalThis.fetch;
  let deactivatedRemote = false;

  try {
    const res = await fetchFn(`${cfg.apiBase}/v1/customer-portal/license-keys/deactivate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        key: stored.key,
        organization_id: stored.organizationId,
        activation_id: stored.activationId,
      }),
    });
    deactivatedRemote = res.ok;
  } catch {
    deactivatedRemote = false;
  }

  deleteStoredLicense();
  return {
    deactivatedRemote,
    message: deactivatedRemote
      ? "License deactivated on Polar.sh and removed locally."
      : "Local license removed (could not reach Polar.sh to release activation slot).",
  };
}
