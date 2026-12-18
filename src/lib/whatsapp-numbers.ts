/**
 * The store's support WhatsApp numbers (PRD A35, migration 0067).
 *
 * The only writer of `whatsapp_numbers`. Every write also refreshes
 * `stores.support_whatsapp` to the first active number, in the same batch, so
 * the surfaces outside /thanks keep reading one value that agrees with the list.
 *
 * The two rules an operator can trip — at most ten numbers, and never zero
 * active — are part of the SQL statement that writes, not a read before it, so
 * two admins clicking at once cannot both pass a check that only one should.
 */

import { normalizePhone } from "./validation.ts";

export const WHATSAPP_NUMBERS_MAX = 30;
export const WHATSAPP_LABEL_MAX = 60;
export const WHATSAPP_DAILY_LIMIT_MAX = 10_000;

export type WhatsappNumber = {
  id: number;
  label: string;
  phone: string;
  is_active: boolean;
  admin_credential_id: number | null;
  admin_username: string | null;
  admin_role: string | null;
  daily_lead_limit: number;
  is_backup: boolean;
  today_count?: number;
};

export type AssignableCsOperator = {
  id: number;
  username: string;
  role: string;
};

export class WhatsappNumberError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "WhatsappNumberError";
    this.status = status;
  }
}

/**
 * The `wa.me` form, or null when /thanks could not use the number: delegates
 * Indonesian prefix normalization to `normalizePhone` (AUD-M12) and requires
 * 62 followed by 8 to 13 digits. The same rule as `thanksWhatsappUrl`, so a
 * saved number is always one the page can open.
 */
export function normalizeWhatsappPhone(input: unknown): string | null {
  const digits = normalizePhone(String(input ?? ""));
  return /^62\d{8,13}$/.test(digits) ? digits : null;
}

/** "62812…" as an Indonesian reader writes it: 0812-3456-7890. */
export function formatWhatsappDisplay(phone: string): string {
  const local = String(phone).replace(/^62/, "0");
  return local.replace(/^(\d{4})(\d{4})(\d+)$/, "$1-$2-$3");
}

/** The header line on the admin page: how /thanks splits COD orders. */
export function whatsappShareSummary(activeCount: number): string {
  if (activeCount <= 0) return "Belum ada nomor aktif — tombol WhatsApp di halaman terima kasih disembunyikan.";
  if (activeCount === 1) return "1 nomor aktif · menerima semua order COD.";
  const share = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 }).format(100 / activeCount);
  return `${activeCount} nomor aktif · tiap nomor ±${share}% order COD, dibagi per order.`;
}

function cleanLabel(input: unknown): string {
  const label = String(input ?? "").trim();
  if (label.length > WHATSAPP_LABEL_MAX) {
    throw new WhatsappNumberError(`Label maksimal ${WHATSAPP_LABEL_MAX} karakter.`, 422);
  }
  return label;
}

function cleanDailyLimit(input: unknown, fallback = 0): number {
  if (input === undefined || input === null || input === "") return fallback;
  const parsed = Number(input);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > WHATSAPP_DAILY_LIMIT_MAX) {
    throw new WhatsappNumberError(
      `Kuota harian harus angka 0 sampai ${WHATSAPP_DAILY_LIMIT_MAX} (0 = tak terbatas).`,
      422,
    );
  }
  return parsed;
}

function cleanCredentialId(input: unknown): number | null {
  if (input === undefined || input === null || input === "" || input === "none") return null;
  const parsed = Number(input);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new WhatsappNumberError("Akun operator CS tidak valid.", 422);
  }
  return parsed;
}

async function assertCredentialExists(database: D1Database, credentialId: number | null): Promise<void> {
  if (credentialId === null) return;
  const row = await database
    .prepare("SELECT id FROM admin_credentials WHERE id = ? LIMIT 1")
    .bind(credentialId)
    .first<{ id: number }>();
  if (!row) {
    throw new WhatsappNumberError("Akun operator CS tidak ditemukan.", 422);
  }
}

function requirePhone(input: unknown): string {
  const phone = normalizeWhatsappPhone(input);
  if (!phone) {
    throw new WhatsappNumberError("Nomor WhatsApp harus nomor Indonesia: 08… atau 628…, 10–15 digit.", 422);
  }
  return phone;
}

function isUniqueViolation(error: unknown): boolean {
  return /UNIQUE constraint failed/i.test(String((error as Error)?.message ?? error));
}

/** Keeps `stores.support_whatsapp` on the first active number; a no-op with none. */
function mirrorStatement(database: D1Database) {
  return database.prepare(
    `UPDATE stores
        SET support_whatsapp = (
          SELECT phone FROM whatsapp_numbers WHERE is_active = 1 ORDER BY id LIMIT 1
        )
      WHERE id = (SELECT id FROM stores ORDER BY id LIMIT 1)
        AND EXISTS (SELECT 1 FROM whatsapp_numbers WHERE is_active = 1)`,
  );
}

export async function listAssignableCsOperators(database: D1Database): Promise<AssignableCsOperator[]> {
  try {
    const result = await database
      .prepare(
        `SELECT id, username, role
           FROM admin_credentials
          WHERE role IN ('customer_service', 'admin', 'owner')
          ORDER BY CASE role WHEN 'customer_service' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, username ASC`,
      )
      .all<{ id: number; username: string; role: string }>();
    return (result.results ?? []).map((row) => ({
      id: Number(row.id),
      username: String(row.username),
      role: String(row.role),
    }));
  } catch {
    return [];
  }
}

export async function listWhatsappNumbers(database: D1Database): Promise<WhatsappNumber[]> {
  const result = await database
    .prepare(
      `SELECT w.id, w.label, w.phone, w.is_active,
              w.admin_credential_id, w.daily_lead_limit, w.is_backup,
              c.username AS admin_username, c.role AS admin_role
         FROM whatsapp_numbers w
         LEFT JOIN admin_credentials c ON c.id = w.admin_credential_id
        ORDER BY w.id`,
    )
    .all<{
      id: number;
      label: string;
      phone: string;
      is_active: number;
      admin_credential_id: number | null;
      daily_lead_limit: number;
      is_backup: number;
      admin_username: string | null;
      admin_role: string | null;
    }>();
  return (result.results ?? []).map((row) => ({
    id: Number(row.id),
    label: String(row.label ?? ""),
    phone: String(row.phone),
    is_active: Number(row.is_active) === 1,
    admin_credential_id: row.admin_credential_id == null ? null : Number(row.admin_credential_id),
    admin_username: row.admin_username ? String(row.admin_username) : null,
    admin_role: row.admin_role ? String(row.admin_role) : null,
    daily_lead_limit: Math.max(0, Number(row.daily_lead_limit) || 0),
    is_backup: Number(row.is_backup) === 1,
  }));
}

export async function addWhatsappNumber(
  database: D1Database,
  input: {
    label?: unknown;
    phone?: unknown;
    admin_credential_id?: unknown;
    daily_lead_limit?: unknown;
    is_backup?: unknown;
  },
  now: Date = new Date(),
): Promise<void> {
  const phone = requirePhone(input.phone);
  const label = cleanLabel(input.label);
  const credentialId = cleanCredentialId(input.admin_credential_id);
  const dailyLeadLimit = cleanDailyLimit(input.daily_lead_limit, 0);
  const isBackup = input.is_backup === true ? 1 : 0;
  await assertCredentialExists(database, credentialId);
  let results: D1Result[];
  try {
    results = await database.batch([
      database
        .prepare(
          `INSERT INTO whatsapp_numbers (label, phone, is_active, admin_credential_id, daily_lead_limit, is_backup, created_at)
           SELECT ?, ?, 1, ?, ?, ?, ?
            WHERE (SELECT COUNT(*) FROM whatsapp_numbers) < ?`,
        )
        .bind(label, phone, credentialId, dailyLeadLimit, isBackup, now.toISOString(), WHATSAPP_NUMBERS_MAX),
      mirrorStatement(database),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) throw new WhatsappNumberError("Nomor ini sudah ada di daftar.", 409);
    throw error;
  }
  if (!results[0]?.meta?.changes) {
    throw new WhatsappNumberError(`Maksimal ${WHATSAPP_NUMBERS_MAX} nomor WhatsApp.`, 409);
  }
}

export async function updateWhatsappNumber(
  database: D1Database,
  id: number,
  input: {
    label?: unknown;
    phone?: unknown;
    is_active?: unknown;
    admin_credential_id?: unknown;
    daily_lead_limit?: unknown;
    is_backup?: unknown;
  },
): Promise<void> {
  if (!Number.isInteger(id) || id < 1) throw new WhatsappNumberError("ID nomor tidak valid.", 422);
  const existing = await database
    .prepare(
      "SELECT label, phone, is_active, admin_credential_id, daily_lead_limit, is_backup FROM whatsapp_numbers WHERE id = ?",
    )
    .bind(id)
    .first<{
      label: string;
      phone: string;
      is_active: number;
      admin_credential_id: number | null;
      daily_lead_limit: number;
      is_backup: number;
    }>();
  if (!existing) throw new WhatsappNumberError("Nomor tidak ditemukan.", 404);

  const label = input.label === undefined ? existing.label : cleanLabel(input.label);
  const phone = input.phone === undefined ? existing.phone : requirePhone(input.phone);
  const active = input.is_active === undefined ? Number(existing.is_active) === 1 : input.is_active === true;
  const credentialId =
    input.admin_credential_id === undefined
      ? existing.admin_credential_id
      : cleanCredentialId(input.admin_credential_id);
  const dailyLeadLimit =
    input.daily_lead_limit === undefined
      ? Math.max(0, Number(existing.daily_lead_limit) || 0)
      : cleanDailyLimit(input.daily_lead_limit, 0);
  const isBackup =
    input.is_backup === undefined ? Number(existing.is_backup) === 1 : input.is_backup === true;
  if (input.admin_credential_id !== undefined) {
    await assertCredentialExists(database, credentialId);
  }

  let results: D1Result[];
  try {
    results = await database.batch([
      database
        .prepare(
          `UPDATE whatsapp_numbers
              SET label = ?, phone = ?, is_active = ?,
                  admin_credential_id = ?, daily_lead_limit = ?, is_backup = ?
            WHERE id = ?
              AND (? = 1 OR EXISTS (
                SELECT 1 FROM whatsapp_numbers WHERE is_active = 1 AND id <> ?
              ))`,
        )
        .bind(label, phone, active ? 1 : 0, credentialId, dailyLeadLimit, isBackup ? 1 : 0, id, active ? 1 : 0, id),
      mirrorStatement(database),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) throw new WhatsappNumberError("Nomor ini sudah ada di daftar.", 409);
    throw error;
  }
  if (!results[0]?.meta?.changes) {
    throw new WhatsappNumberError("Minimal satu nomor harus tetap aktif.", 409);
  }
}

export async function removeWhatsappNumber(database: D1Database, id: number): Promise<void> {
  if (!Number.isInteger(id) || id < 1) throw new WhatsappNumberError("ID nomor tidak valid.", 422);
  const results = await database.batch([
    database
      .prepare(
        `DELETE FROM whatsapp_numbers
          WHERE id = ?
            AND (is_active = 0 OR EXISTS (
              SELECT 1 FROM whatsapp_numbers WHERE is_active = 1 AND id <> ?
            ))`,
      )
      .bind(id, id),
    mirrorStatement(database),
  ]);
  if (results[0]?.meta?.changes) return;
  const exists = await database
    .prepare("SELECT 1 AS found FROM whatsapp_numbers WHERE id = ?")
    .bind(id)
    .first();
  throw exists
    ? new WhatsappNumberError("Minimal satu nomor harus tetap aktif.", 409)
    : new WhatsappNumberError("Nomor tidak ditemukan.", 404);
}

/**
 * What /thanks may hand a buyer to: the active numbers in id order, or, for a
 * store whose list is empty (no number at install, or one the migration could
 * not normalise), the legacy `stores.support_whatsapp`. Never throws: a failed
 * read is an empty list, and the page then hides its WhatsApp button.
 */
export async function activeThanksNumbers(database: D1Database): Promise<string[]> {
  try {
    const result = await database
      .prepare("SELECT phone FROM whatsapp_numbers WHERE is_active = 1 ORDER BY id")
      .all<{ phone: string }>();
    const phones = (result.results ?? []).map((row) => String(row.phone));
    if (phones.length) return phones;
  } catch (error) {
    console.error("thanks-whatsapp-numbers-load", error);
  }
  try {
    const store = await database
      .prepare("SELECT support_whatsapp FROM stores ORDER BY id LIMIT 1")
      .first<{ support_whatsapp: string | null }>();
    const legacy = normalizeWhatsappPhone(store?.support_whatsapp);
    return legacy ? [legacy] : [];
  } catch (error) {
    console.error("thanks-whatsapp-legacy-load", error);
    return [];
  }
}
