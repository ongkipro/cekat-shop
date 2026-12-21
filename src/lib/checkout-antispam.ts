import { isValidWa62, normalizePhone } from "./validation.ts";

/**
 * Configurable phone blocklist & checkout anti-spam rules (PRD A49, REQ-293).
 *
 * Uses the canonical `normalizePhone` (AUD-M12) so every Indonesian phone
 * representation (`08...`, `+62...`, `62...`, `0062...`, dashes/spaces) maps
 * to one normalized key in `blocked_phones`.
 */

export const CHECKOUT_MIN_ADDRESS_MIN = 10;
export const CHECKOUT_MIN_ADDRESS_MAX = 150;
export const CHECKOUT_MIN_ADDRESS_DEFAULT = 10;

export const CHECKOUT_RATE_LIMIT_MAX_MIN = 1;
export const CHECKOUT_RATE_LIMIT_MAX_MAX = 100;
export const CHECKOUT_RATE_LIMIT_MAX_DEFAULT = 10;

export const CHECKOUT_RATE_LIMIT_WINDOW_MIN = 1;
export const CHECKOUT_RATE_LIMIT_WINDOW_MAX = 60;
export const CHECKOUT_RATE_LIMIT_WINDOW_DEFAULT = 1;

export const BLOCKED_PHONE_REASON_MAX = 200;
export const BLOCKED_PHONES_LIST_MAX = 200;

/**
 * Intentionally generic buyer-facing refusal copy: never reveals that a
 * blocklist exists or why the phone was blocked (REQ-293).
 */
export const BLOCKED_PHONE_REJECT_MESSAGE =
  "Pesanan tidak dapat diproses saat ini. Silakan hubungi admin toko.";

export type CheckoutAntiSpamConfig = {
  minAddressChars: number;
  rateLimitMax: number;
  rateLimitWindowMin: number;
};

export type BlockedPhoneRecord = {
  id: number;
  phone_normalized: string;
  reason: string;
  blocked_by: string;
  created_at: string;
};

export class AntiSpamValidationError extends Error {}
export class BlockedPhoneConflictError extends Error {}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.trunc(num);
  return Math.max(min, Math.min(max, rounded));
}

export function defaultCheckoutAntiSpamConfig(): CheckoutAntiSpamConfig {
  return {
    minAddressChars: CHECKOUT_MIN_ADDRESS_DEFAULT,
    rateLimitMax: CHECKOUT_RATE_LIMIT_MAX_DEFAULT,
    rateLimitWindowMin: CHECKOUT_RATE_LIMIT_WINDOW_DEFAULT,
  };
}

/**
 * Loads store-level checkout anti-spam settings. Fails open to safe defaults
 * so a transient D1 hiccup never blocks legitimate checkout revenue.
 */
export async function loadCheckoutAntiSpamConfig(
  database: D1Database | undefined,
): Promise<CheckoutAntiSpamConfig> {
  const defaults = defaultCheckoutAntiSpamConfig();
  if (!database?.prepare) return defaults;
  try {
    const row = await database
      .prepare(
        `SELECT checkout_min_address_chars,
                checkout_rate_limit_max,
                checkout_rate_limit_window_min
         FROM stores
         ORDER BY id
         LIMIT 1`,
      )
      .first<{
        checkout_min_address_chars?: number | null;
        checkout_rate_limit_max?: number | null;
        checkout_rate_limit_window_min?: number | null;
      }>();
    if (!row) return defaults;
    return {
      minAddressChars: clampInt(
        row.checkout_min_address_chars,
        CHECKOUT_MIN_ADDRESS_MIN,
        CHECKOUT_MIN_ADDRESS_MAX,
        CHECKOUT_MIN_ADDRESS_DEFAULT,
      ),
      rateLimitMax: clampInt(
        row.checkout_rate_limit_max,
        CHECKOUT_RATE_LIMIT_MAX_MIN,
        CHECKOUT_RATE_LIMIT_MAX_MAX,
        CHECKOUT_RATE_LIMIT_MAX_DEFAULT,
      ),
      rateLimitWindowMin: clampInt(
        row.checkout_rate_limit_window_min,
        CHECKOUT_RATE_LIMIT_WINDOW_MIN,
        CHECKOUT_RATE_LIMIT_WINDOW_MAX,
        CHECKOUT_RATE_LIMIT_WINDOW_DEFAULT,
      ),
    };
  } catch (error) {
    console.error("checkout-antispam-config-read-failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return defaults;
  }
}

export function parseCheckoutAntiSpamInput(body: Record<string, unknown>): CheckoutAntiSpamConfig {
  const minAddrRaw = body.checkout_min_address_chars ?? body.minAddressChars;
  const maxRaw = body.checkout_rate_limit_max ?? body.rateLimitMax;
  const winRaw = body.checkout_rate_limit_window_min ?? body.rateLimitWindowMin;

  const minAddressChars = Number(minAddrRaw);
  const rateLimitMax = Number(maxRaw);
  const rateLimitWindowMin = Number(winRaw);

  if (
    !Number.isInteger(minAddressChars) ||
    minAddressChars < CHECKOUT_MIN_ADDRESS_MIN ||
    minAddressChars > CHECKOUT_MIN_ADDRESS_MAX
  ) {
    throw new AntiSpamValidationError(
      `Minimal karakter alamat harus bilangan bulat antara ${CHECKOUT_MIN_ADDRESS_MIN} sampai ${CHECKOUT_MIN_ADDRESS_MAX}.`,
    );
  }
  if (
    !Number.isInteger(rateLimitMax) ||
    rateLimitMax < CHECKOUT_RATE_LIMIT_MAX_MIN ||
    rateLimitMax > CHECKOUT_RATE_LIMIT_MAX_MAX
  ) {
    throw new AntiSpamValidationError(
      `Batas percobaan checkout harus antara ${CHECKOUT_RATE_LIMIT_MAX_MIN} sampai ${CHECKOUT_RATE_LIMIT_MAX_MAX}.`,
    );
  }
  if (
    !Number.isInteger(rateLimitWindowMin) ||
    rateLimitWindowMin < CHECKOUT_RATE_LIMIT_WINDOW_MIN ||
    rateLimitWindowMin > CHECKOUT_RATE_LIMIT_WINDOW_MAX
  ) {
    throw new AntiSpamValidationError(
      `Jendela rate limit harus antara ${CHECKOUT_RATE_LIMIT_WINDOW_MIN} sampai ${CHECKOUT_RATE_LIMIT_WINDOW_MAX} menit.`,
    );
  }

  return { minAddressChars, rateLimitMax, rateLimitWindowMin };
}

export async function updateCheckoutAntiSpamConfig(
  database: D1Database,
  config: CheckoutAntiSpamConfig,
): Promise<CheckoutAntiSpamConfig> {
  const result = await database
    .prepare(
      `UPDATE stores
          SET checkout_min_address_chars = ?,
              checkout_rate_limit_max = ?,
              checkout_rate_limit_window_min = ?
        WHERE id = (SELECT id FROM stores ORDER BY id LIMIT 1)`,
    )
    .bind(config.minAddressChars, config.rateLimitMax, config.rateLimitWindowMin)
    .run();
  if (!result.meta?.changes) {
    throw new AntiSpamValidationError("Data toko tidak ditemukan.");
  }
  return config;
}

/**
 * Checks whether a buyer phone number is on the store's blocklist.
 * Fails open on D1 read errors so checkout availability is preserved.
 */
export async function isPhoneBlocked(
  database: D1Database | undefined,
  rawPhone: string,
): Promise<boolean> {
  if (!database?.prepare) return false;
  const normalized = normalizePhone(rawPhone);
  if (!normalized || !isValidWa62(normalized)) return false;
  try {
    const row = await database
      .prepare("SELECT id FROM blocked_phones WHERE phone_normalized = ? LIMIT 1")
      .bind(normalized)
      .first<{ id: number }>();
    return Boolean(row?.id);
  } catch (error) {
    // lazy: fail-open on D1 read failure to preserve checkout revenue availability;
    // upgrade with a health counter/alert if checkout-blocklist-read-failed spikes.
    console.error("checkout-blocklist-read-failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export async function listBlockedPhones(
  database: D1Database,
  search = "",
): Promise<BlockedPhoneRecord[]> {
  const trimmed = search.trim().slice(0, 80);
  if (!trimmed) {
    const res = await database
      .prepare(
        `SELECT id, phone_normalized, reason, blocked_by, created_at
         FROM blocked_phones
         ORDER BY id DESC
         LIMIT ?`,
      )
      .bind(BLOCKED_PHONES_LIST_MAX)
      .all<BlockedPhoneRecord>();
    return res.results ?? [];
  }
  const normalizedTerm = normalizePhone(trimmed);
  const likeRaw = `%${trimmed}%`;
  const likePhone = normalizedTerm ? `%${normalizedTerm}%` : likeRaw;
  const res = await database
    .prepare(
      `SELECT id, phone_normalized, reason, blocked_by, created_at
       FROM blocked_phones
       WHERE phone_normalized LIKE ? OR phone_normalized LIKE ? OR reason LIKE ?
       ORDER BY id DESC
       LIMIT ?`,
    )
    .bind(likePhone, likeRaw, likeRaw, BLOCKED_PHONES_LIST_MAX)
    .all<BlockedPhoneRecord>();
  return res.results ?? [];
}

export async function addBlockedPhone(
  database: D1Database,
  input: { phone: string; reason?: string; blockedBy: string },
): Promise<BlockedPhoneRecord> {
  const normalized = normalizePhone(input.phone);
  if (!isValidWa62(normalized)) {
    throw new AntiSpamValidationError(
      "Nomor HP/WhatsApp tidak valid. Gunakan nomor Indonesia aktif (contoh: 081234567890).",
    );
  }
  const reason = String(input.reason || "").trim().slice(0, BLOCKED_PHONE_REASON_MAX);
  const blockedBy = String(input.blockedBy || "admin").trim().slice(0, 80);

  const existing = await database
    .prepare("SELECT id FROM blocked_phones WHERE phone_normalized = ? LIMIT 1")
    .bind(normalized)
    .first<{ id: number }>();
  if (existing?.id) {
    throw new BlockedPhoneConflictError(
      `Nomor ${normalized} sudah ada di daftar blokir.`,
    );
  }

  try {
    const inserted = await database
      .prepare(
        `INSERT INTO blocked_phones (phone_normalized, reason, blocked_by)
         VALUES (?, ?, ?)
         RETURNING id, phone_normalized, reason, blocked_by, created_at`,
      )
      .bind(normalized, reason, blockedBy)
      .first<BlockedPhoneRecord>();
    if (!inserted) {
      throw new Error("Gagal menyimpan nomor blokir.");
    }
    return inserted;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/UNIQUE constraint failed/i.test(message)) {
      throw new BlockedPhoneConflictError(
        `Nomor ${normalized} sudah ada di daftar blokir.`,
      );
    }
    throw error;
  }
}

export async function deleteBlockedPhone(
  database: D1Database,
  id: number,
): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0) {
    throw new AntiSpamValidationError("ID nomor blokir tidak valid.");
  }
  const res = await database
    .prepare("DELETE FROM blocked_phones WHERE id = ?")
    .bind(id)
    .run();
  return Boolean(res.meta?.changes);
}

export type CheckoutAntiSpamCheckResult =
  | { allowed: true }
  | { allowed: false; status: 422; code: "VALIDATION_ERROR"; error: string }
  | { allowed: false; status: 403; code: "ORDER_REJECTED"; error: string };

/**
 * Shared guard invoked by public checkout handlers (`submit-order`,
 * `submit-middle-order`, `/api/v1/checkout`) after rate-limit & schema parse.
 */
export async function checkCheckoutAntiSpam(
  database: D1Database | undefined,
  input: { address?: string; customerPhone: string; config?: CheckoutAntiSpamConfig },
): Promise<CheckoutAntiSpamCheckResult> {
  const config = input.config ?? (await loadCheckoutAntiSpamConfig(database));
  if (input.address !== undefined && input.address.trim().length < config.minAddressChars) {
    return {
      allowed: false,
      status: 422,
      code: "VALIDATION_ERROR",
      error: `Alamat lengkap minimal ${config.minAddressChars} karakter`,
    };
  }
  if (await isPhoneBlocked(database, input.customerPhone)) {
    return {
      allowed: false,
      status: 403,
      code: "ORDER_REJECTED",
      error: BLOCKED_PHONE_REJECT_MESSAGE,
    };
  }
  return { allowed: true };
}
