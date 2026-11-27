import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "../pricing/models.js";
import type { ClientProfile, SellerProfile } from "../types.js";

const FREE_CLIENT_LIMIT = 1;

function getClientsPath(): string {
  return path.join(getConfigDir(), "clients.json");
}

function getSellerPath(): string {
  return path.join(getConfigDir(), "seller.json");
}

export function loadClients(): ClientProfile[] {
  const file = getClientsPath();
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as ClientProfile[]) : [];
  } catch {
    return [];
  }
}

export function saveClient(client: ClientProfile, isPro: boolean): ClientProfile[] {
  const existing = loadClients();
  const idx = existing.findIndex((c) => c.id.toLowerCase() === client.id.toLowerCase());
  if (idx === -1 && !isPro && existing.length >= FREE_CLIENT_LIMIT) {
    throw new Error(
      `Free tier supports ${FREE_CLIENT_LIMIT} saved client profile. Upgrade to PromptBill Pro ($19 one-time) for unlimited multi-client profiles.`,
    );
  }
  const updated = [...existing];
  if (idx >= 0) {
    updated[idx] = client;
  } else {
    updated.push(client);
  }
  fs.mkdirSync(getConfigDir(), { recursive: true });
  fs.writeFileSync(getClientsPath(), JSON.stringify(updated, null, 2), "utf8");
  return updated;
}

export function removeClient(id: string): boolean {
  const existing = loadClients();
  const next = existing.filter((c) => c.id.toLowerCase() !== id.toLowerCase());
  if (next.length === existing.length) return false;
  fs.mkdirSync(getConfigDir(), { recursive: true });
  fs.writeFileSync(getClientsPath(), JSON.stringify(next, null, 2), "utf8");
  return true;
}

export function loadSellerProfile(): SellerProfile {
  const file = getSellerPath();
  if (!fs.existsSync(file)) {
    return {
      name: "Independent Software Studio",
      email: "billing@example.com",
      taxId: "",
      address: "",
      paymentDetails: "Bank transfer / Wise — Net 14 days",
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<SellerProfile>;
    return {
      name: parsed.name || "Independent Software Studio",
      email: parsed.email || "",
      taxId: parsed.taxId || "",
      address: parsed.address || "",
      paymentDetails: parsed.paymentDetails || "Bank transfer / Wise — Net 14 days",
    };
  } catch {
    return { name: "Independent Software Studio" };
  }
}

export function saveSellerProfile(profile: SellerProfile): SellerProfile {
  fs.mkdirSync(getConfigDir(), { recursive: true });
  fs.writeFileSync(getSellerPath(), JSON.stringify(profile, null, 2), "utf8");
  return profile;
}
