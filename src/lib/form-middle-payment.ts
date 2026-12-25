import { isProvinceExcluded, normalizeProvinceCode } from "./province.ts";

export const MIDDLE_PAYMENT_HANDOFF_KEY = "adsbook_middle_payment_handoff";
export const MIDDLE_PAYMENT_HANDOFF_TTL_MS = 15 * 60_000;

export type MiddlePaymentOption = {
  code: string;
  payment_method: string;
  channel_code?: string | null;
  seller_bank_account_id?: number;
  bank_code?: string;
  name: string;
  description?: string;
  logo_url?: string;
  is_active?: boolean;
};

export type MiddlePaymentHandoff = {
  productSlug: string;
  customerName: string;
  customerPhone: string;
  address: string;
  paymentMethod: string;
  paymentChannel: string;
  sellerBankAccountId: number | null;
  createdAt: number;
};

export function visibleMiddlePaymentOptions(
  options: MiddlePaymentOption[],
  province: string,
  codDisabledProvinceCodes: string[],
) {
  return isProvinceExcluded(
    normalizeProvinceCode(province),
    codDisabledProvinceCodes,
  )
    ? options.filter((option) => option.payment_method !== "cod")
    : options;
}

/**
 * Parses and validates the same-origin sessionStorage handoff from middle-form
 * to `/full-form`. Enforces finite numeric `createdAt`, non-negative age
 * (`0 <= age <= 15 min`), exact `productSlug` match, and string/integer bounds.
 */
export function parseMiddlePaymentHandoff(
  raw: string | null,
  expectedProductSlug: string,
  nowMs = Date.now(),
): MiddlePaymentHandoff | null {
  if (!raw || !expectedProductSlug) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const value = parsed as Record<string, unknown>;
    if (
      typeof value.productSlug !== "string" ||
      value.productSlug !== expectedProductSlug
    ) {
      return null;
    }
    if (typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt)) {
      return null;
    }
    const age = nowMs - value.createdAt;
    if (age < 0 || age > MIDDLE_PAYMENT_HANDOFF_TTL_MS) {
      return null;
    }
    if (typeof value.paymentMethod !== "string" || !value.paymentMethod.trim()) {
      return null;
    }
    const customerName =
      typeof value.customerName === "string" ? value.customerName.slice(0, 120) : "";
    const customerPhone =
      typeof value.customerPhone === "string" ? value.customerPhone.slice(0, 32) : "";
    const address =
      typeof value.address === "string" ? value.address.slice(0, 500) : "";
    const paymentChannel =
      typeof value.paymentChannel === "string" ? value.paymentChannel.slice(0, 64) : "";
    const rawBankId = value.sellerBankAccountId;
    const sellerBankAccountId =
      typeof rawBankId === "number" && Number.isInteger(rawBankId) && rawBankId > 0
        ? rawBankId
        : null;
    return {
      productSlug: value.productSlug,
      customerName,
      customerPhone,
      address,
      paymentMethod: value.paymentMethod.trim().slice(0, 40),
      paymentChannel,
      sellerBankAccountId,
      createdAt: value.createdAt,
    };
  } catch {
    return null;
  }
}
