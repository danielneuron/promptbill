/**
 * Polar.sh public integration settings for PromptBill Pro ($19 one-time).
 *
 * Uses Polar's official public Customer Portal License Keys API
 * (`/v1/customer-portal/license-keys/activate|validate|deactivate`).
 * No secret API token is ever required on the client.
 */
export const POLAR_API_BASE =
  process.env.PROMPTBILL_POLAR_API_BASE || "https://api.polar.sh";

export const DEFAULT_POLAR_ORG_ID =
  process.env.PROMPTBILL_POLAR_ORG_ID || "39f0b7ec-7230-4e14-8c05-f3dacb9b49c1";

export const DEFAULT_POLAR_CHECKOUT_URL =
  process.env.PROMPTBILL_POLAR_CHECKOUT_URL ||
  "https://buy.polar.sh/polar_cl_nt4ZjAvyc4GPO6MTtMLon47i8uMXyr64IF2nM0Omm4A";

export const POLAR_PRODUCT_PRICE_USD = 19;

export function getPolarConfig(): {
  apiBase: string;
  organizationId: string;
  checkoutUrl: string;
  configured: boolean;
} {
  const organizationId =
    process.env.PROMPTBILL_POLAR_ORG_ID || DEFAULT_POLAR_ORG_ID;
  const checkoutUrl =
    process.env.PROMPTBILL_POLAR_CHECKOUT_URL || DEFAULT_POLAR_CHECKOUT_URL;
  const apiBase = process.env.PROMPTBILL_POLAR_API_BASE || POLAR_API_BASE;
  const configured =
    Boolean(organizationId) &&
    organizationId !== "POLAR_ORG_ID_PENDING" &&
    !organizationId.includes("PENDING");
  return { apiBase, organizationId, checkoutUrl, configured };
}
