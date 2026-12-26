export const MIDDLE_PAYMENT_HANDOFF_KEY = "adsbook_middle_payment_handoff";
export const MIDDLE_PAYMENT_HANDOFF_TTL_MS = 15 * 60_000;

export const ALLOWED_MIDDLE_PAYMENT_METHODS = new Set<string>([
  "manual_transfer",
  "bank_transfer",
  "qris",
]);

export type AllowedMiddlePaymentMethod =
  | "manual_transfer"
  | "bank_transfer"
  | "qris";

export function isAllowedMiddlePaymentMethod(
  value: unknown,
): value is AllowedMiddlePaymentMethod {
  return typeof value === "string" && ALLOWED_MIDDLE_PAYMENT_METHODS.has(value);
}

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
  paymentMethod: AllowedMiddlePaymentMethod;
  paymentChannel: string;
  sellerBankAccountId: number | null;
  createdAt: number;
};

/**
 * Middle Form exposes only explicitly active non-COD payment methods
 * (`manual_transfer`, `bank_transfer` VA, `qris`). Unknown methods, COD
 * variants, and inactive/omitted `is_active` entries fail closed.
 */
export function visibleMiddlePaymentOptions(
  options: MiddlePaymentOption[],
) {
  return options.filter(
    (option) =>
      Boolean(option) &&
      option.is_active === true &&
      isAllowedMiddlePaymentMethod(option.payment_method),
  );
}

/**
 * Parses and validates the same-origin sessionStorage handoff from middle-form
 * to `/full-form`. Enforces finite numeric `createdAt`, non-negative age
 * (`0 <= age <= 15 min`), exact `productSlug` match, allowlisted non-COD
 * `paymentMethod`, and string/integer bounds.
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
    if (!isAllowedMiddlePaymentMethod(value.paymentMethod)) {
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
      paymentMethod: value.paymentMethod,
      paymentChannel,
      sellerBankAccountId,
      createdAt: value.createdAt,
    };
  } catch {
    return null;
  }
}
