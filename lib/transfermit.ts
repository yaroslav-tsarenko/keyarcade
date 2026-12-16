import { createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_API_BASE = "https://app.transfermit.com/api/v1";

function getPaymentsBaseUrl(): string {
  const raw = (process.env.TRANSFERMIT_API_URL ?? DEFAULT_API_BASE).trim().replace(/\/+$/, "");
  return raw.endsWith("/payments") ? raw : `${raw}/payments`;
}

function getApiKey(): string {
  return (process.env.TRANSFERMIT_API_KEY ?? "").trim();
}

function getSigningKey(): string {
  return (process.env.TRANSFERMIT_SIGNING_KEY ?? "").trim();
}

export function isTransfermitConfigured(): boolean {
  return getApiKey().length > 0;
}

export type TransfermitPaymentMethod = "BASIC_CARD" | "APPLEPAY";

export function normalizeTransfermitPaymentMethod(method?: string | null): TransfermitPaymentMethod {
  return method === "APPLEPAY" ? "APPLEPAY" : "BASIC_CARD";
}

export interface TransfermitCustomer {
  referenceId: string;
  firstName?: string;
  lastName?: string;
  email: string;
  dateOfBirth?: string;
  phone?: string;
  ip?: string;
}

export interface TransfermitBillingAddress {
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  countryCode?: string;
  postalCode?: string;
  state?: string;
}

export interface CreateTransfermitPaymentInput {
  amount: number;
  currency: string;
  description: string;
  referenceId: string;
  customer: TransfermitCustomer;
  billingAddress?: TransfermitBillingAddress;
  returnUrl: string;
  webhookUrl: string;
  paymentMethod?: TransfermitPaymentMethod;
}

export interface TransfermitPaymentResult {
  id: string;
  state: string;
  redirectUrl?: string;
  amount?: number;
  currency?: string;
  referenceId?: string;
  paymentType?: string;
  paymentMethod?: string;
  raw: Record<string, unknown>;
}

/** Formats a phone number as `<2-digit country code> <rest>` expected by Transfermit. */
export function formatTransfermitPhone(phone?: string | null): string | undefined {
  if (!phone) return undefined;
  const cleaned = phone.trim().replace(/^\+/, "").replace(/[^\d]/g, "");
  if (!cleaned) return undefined;
  return cleaned.replace(/^(\d{2})(\d+)$/, "$1 $2");
}

async function transfermitRequest<T>(method: "GET" | "POST", path = "", body?: unknown): Promise<T> {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error("TRANSFERMIT_API_KEY is not configured");
  }

  const url = `${getPaymentsBaseUrl()}${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: method === "POST" && body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });

  const text = await res.text().catch(() => "");
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }

  if (!res.ok) {
    const errMsg =
      (typeof data.message === "string" && data.message) ||
      (typeof data.error === "string" && data.error) ||
      `Transfermit API HTTP ${res.status}`;
    throw new Error(errMsg);
  }

  return data as T;
}

function normalizePaymentResult(data: Record<string, unknown>): TransfermitPaymentResult {
  const payload =
    data.result && typeof data.result === "object"
      ? (data.result as Record<string, unknown>)
      : data;

  return {
    id: String(payload.id ?? ""),
    state: String(payload.state ?? ""),
    redirectUrl: typeof payload.redirectUrl === "string" && payload.redirectUrl ? payload.redirectUrl : undefined,
    amount: typeof payload.amount === "number" ? payload.amount : undefined,
    currency: typeof payload.currency === "string" ? payload.currency : undefined,
    referenceId: typeof payload.referenceId === "string" ? payload.referenceId : undefined,
    paymentType: typeof payload.paymentType === "string" ? payload.paymentType : undefined,
    paymentMethod: typeof payload.paymentMethod === "string" ? payload.paymentMethod : undefined,
    raw: payload,
  };
}

export async function createTransfermitPayment(
  input: CreateTransfermitPaymentInput,
): Promise<TransfermitPaymentResult> {
  const payload: Record<string, unknown> = {
    paymentType: "DEPOSIT",
    paymentMethod: input.paymentMethod ?? "BASIC_CARD",
    amount: Number(input.amount.toFixed(2)),
    currency: input.currency,
    description: input.description,
    referenceId: input.referenceId,
    customer: input.customer,
    returnUrl: input.returnUrl,
    webhookUrl: input.webhookUrl,
  };

  if (input.billingAddress && Object.values(input.billingAddress).some(Boolean)) {
    payload.billingAddress = input.billingAddress;
  }

  const data = await transfermitRequest<Record<string, unknown>>("POST", "", payload);
  return normalizePaymentResult(data);
}

export async function getTransfermitPayment(paymentId: string): Promise<TransfermitPaymentResult> {
  const data = await transfermitRequest<Record<string, unknown>>(
    "GET",
    `/${encodeURIComponent(paymentId)}`,
  );
  return normalizePaymentResult(data);
}

/**
 * Verifies the Transfermit `Signature` webhook header using HMAC-SHA256
 * over the raw request body with `TRANSFERMIT_SIGNING_KEY`.
 */
export function verifyTransfermitSignature(rawBody: string, signatureHeader: string | null): boolean {
  const signingKey = getSigningKey();
  // No key configured: refuse, otherwise anyone could mark orders as paid.
  if (!signingKey) return false;
  if (!signatureHeader) return false;

  const expected = createHmac("sha256", signingKey).update(rawBody, "utf8").digest("hex");
  const actual = signatureHeader.trim().toLowerCase();

  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
