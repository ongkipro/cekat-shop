/**
 * Structured close/cancel/lost order reasons and CS notes (PRD A49, REQ-292).
 *
 * Uses the single vocabulary aligned with REQ-282 / ADR-039 (`closing`,
 * `cancel`, `lost`). `cs_reason_id` and `cs_note` live on `orders` and never
 * mutate `payment_status` or `shipping_status`.
 */

export const ORDER_REASON_CATEGORIES = ["closing", "cancel", "lost"] as const;
export type OrderReasonCategory = (typeof ORDER_REASON_CATEGORIES)[number];

export const ORDER_REASON_CATEGORY_LABELS: Record<OrderReasonCategory, string> = {
  closing: "Closing",
  cancel: "Batal",
  lost: "Tidak Closing",
};

export const ORDER_REASON_LABEL_MIN = 2;
export const ORDER_REASON_LABEL_MAX = 80;
export const ORDER_CS_NOTE_MAX = 500;
export const ORDER_REASONS_MAX_TOTAL = 100;

export type OrderReasonRecord = {
  id: number;
  label: string;
  category: OrderReasonCategory;
  sort_order: number;
  is_active: number;
  created_at: string;
};

export class OrderReasonValidationError extends Error {}
export class OrderReasonConflictError extends Error {}

export function isOrderReasonCategory(value: unknown): value is OrderReasonCategory {
  return (
    typeof value === "string" &&
    (ORDER_REASON_CATEGORIES as readonly string[]).includes(value)
  );
}

export function sanitizeOrderCsNote(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  return trimmed.slice(0, ORDER_CS_NOTE_MAX);
}

export async function listOrderReasons(
  database: D1Database,
  options: { includeInactive?: boolean; category?: OrderReasonCategory } = {},
): Promise<OrderReasonRecord[]> {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (!options.includeInactive) {
    parts.push("is_active = 1");
  }
  if (options.category) {
    parts.push("category = ?");
    params.push(options.category);
  }
  const where = parts.length ? `WHERE ${parts.join(" AND ")}` : "";
  const res = await database
    .prepare(
      `SELECT id, label, category, sort_order, is_active, created_at
       FROM order_reasons
       ${where}
       ORDER BY category ASC, sort_order ASC, id ASC
       LIMIT ?`,
    )
    .bind(...params, ORDER_REASONS_MAX_TOTAL)
    .all<OrderReasonRecord>();
  return (res.results ?? []).map((row) => ({
    ...row,
    id: Number(row.id),
    sort_order: Number(row.sort_order) || 0,
    is_active: Number(row.is_active) === 1 ? 1 : 0,
  }));
}

export async function createOrderReason(
  database: D1Database,
  input: { label: unknown; category: unknown; sortOrder?: unknown },
): Promise<OrderReasonRecord> {
  const label = String(input.label ?? "").trim();
  if (label.length < ORDER_REASON_LABEL_MIN || label.length > ORDER_REASON_LABEL_MAX) {
    throw new OrderReasonValidationError(
      `Label alasan harus ${ORDER_REASON_LABEL_MIN}–${ORDER_REASON_LABEL_MAX} karakter.`,
    );
  }
  const category = String(input.category ?? "").trim().toLowerCase();
  if (!isOrderReasonCategory(category)) {
    throw new OrderReasonValidationError(
      "Kategori alasan harus closing, cancel, atau lost.",
    );
  }
  const countRow = await database
    .prepare("SELECT COUNT(*) AS count FROM order_reasons")
    .first<{ count: number }>();
  if (Number(countRow?.count || 0) >= ORDER_REASONS_MAX_TOTAL) {
    throw new OrderReasonValidationError(
      `Maksimal ${ORDER_REASONS_MAX_TOTAL} alasan per toko.`,
    );
  }
  const sortOrderRaw = Number(input.sortOrder ?? 0);
  const sortOrder = Number.isFinite(sortOrderRaw)
    ? Math.max(0, Math.min(9999, Math.trunc(sortOrderRaw)))
    : 0;

  try {
    const inserted = await database
      .prepare(
        `INSERT INTO order_reasons (label, category, sort_order, is_active)
         VALUES (?, ?, ?, 1)
         RETURNING id, label, category, sort_order, is_active, created_at`,
      )
      .bind(label, category, sortOrder)
      .first<OrderReasonRecord>();
    if (!inserted) throw new Error("Gagal menyimpan alasan order.");
    return {
      ...inserted,
      id: Number(inserted.id),
      sort_order: Number(inserted.sort_order) || 0,
      is_active: Number(inserted.is_active) === 1 ? 1 : 0,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/UNIQUE constraint failed/i.test(msg)) {
      throw new OrderReasonConflictError(
        `Alasan "${label}" pada kategori ${ORDER_REASON_CATEGORY_LABELS[category]} sudah ada.`,
      );
    }
    throw error;
  }
}

export async function updateOrderReason(
  database: D1Database,
  id: number,
  input: { label?: unknown; isActive?: unknown; sortOrder?: unknown },
): Promise<OrderReasonRecord | null> {
  if (!Number.isInteger(id) || id <= 0) {
    throw new OrderReasonValidationError("ID alasan tidak valid.");
  }
  const sets: string[] = [];
  const params: unknown[] = [];

  if (input.label !== undefined) {
    const label = String(input.label).trim();
    if (label.length < ORDER_REASON_LABEL_MIN || label.length > ORDER_REASON_LABEL_MAX) {
      throw new OrderReasonValidationError(
        `Label alasan harus ${ORDER_REASON_LABEL_MIN}–${ORDER_REASON_LABEL_MAX} karakter.`,
      );
    }
    sets.push("label = ?");
    params.push(label);
  }
  if (input.isActive !== undefined) {
    sets.push("is_active = ?");
    params.push(Boolean(input.isActive) ? 1 : 0);
  }
  if (input.sortOrder !== undefined) {
    const n = Number(input.sortOrder);
    if (!Number.isInteger(n) || n < 0 || n > 9999) {
      throw new OrderReasonValidationError("Urutan harus bilangan bulat 0–9999.");
    }
    sets.push("sort_order = ?");
    params.push(n);
  }
  if (!sets.length) {
    throw new OrderReasonValidationError("Tidak ada perubahan alasan yang dikirim.");
  }

  try {
    const updated = await database
      .prepare(
        `UPDATE order_reasons
            SET ${sets.join(", ")}
          WHERE id = ?
          RETURNING id, label, category, sort_order, is_active, created_at`,
      )
      .bind(...params, id)
      .first<OrderReasonRecord>();
    if (!updated) return null;
    return {
      ...updated,
      id: Number(updated.id),
      sort_order: Number(updated.sort_order) || 0,
      is_active: Number(updated.is_active) === 1 ? 1 : 0,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/UNIQUE constraint failed/i.test(msg)) {
      throw new OrderReasonConflictError("Label alasan tersebut sudah dipakai di kategori yang sama.");
    }
    throw error;
  }
}

/**
 * Deletes an unused reason; if historical orders reference it, soft-deactivates
 * it instead so existing order analytics and filters keep their label intact.
 */
export async function deleteOrDeactivateOrderReason(
  database: D1Database,
  id: number,
): Promise<{ status: "deleted" | "deactivated" | "not_found" }> {
  if (!Number.isInteger(id) || id <= 0) {
    throw new OrderReasonValidationError("ID alasan tidak valid.");
  }
  const existing = await database
    .prepare("SELECT id FROM order_reasons WHERE id = ? LIMIT 1")
    .bind(id)
    .first<{ id: number }>();
  if (!existing) return { status: "not_found" };

  const inUse = await database
    .prepare("SELECT id FROM orders WHERE cs_reason_id = ? LIMIT 1")
    .bind(id)
    .first<{ id: number }>();
  if (inUse?.id) {
    await database
      .prepare("UPDATE order_reasons SET is_active = 0 WHERE id = ?")
      .bind(id)
      .run();
    return { status: "deactivated" };
  }
  await database.prepare("DELETE FROM order_reasons WHERE id = ?").bind(id).run();
  return { status: "deleted" };
}

/**
 * Validates that a reason ID exists, is active, and matches one of the allowed
 * categories for the transition (e.g., `closing` for `closed`, `lost` for
 * `lost`, `cancel` for `cancelled`). Returns the normalized integer ID or null
 * when no reason was provided.
 */
export async function validateOrderReasonForTransition(
  database: D1Database,
  rawReasonId: unknown,
  allowedCategories: readonly OrderReasonCategory[],
): Promise<{ ok: true; reasonId: number | null; label: string | null } | { ok: false; error: string }> {
  if (rawReasonId === null || rawReasonId === undefined || rawReasonId === "") {
    return { ok: true, reasonId: null, label: null };
  }
  const id = Number(rawReasonId);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, error: "ID alasan order tidak valid." };
  }
  const row = await database
    .prepare("SELECT id, label, category, is_active FROM order_reasons WHERE id = ? LIMIT 1")
    .bind(id)
    .first<{ id: number; label: string; category: string; is_active: number }>();
  if (!row || Number(row.is_active) !== 1) {
    return { ok: false, error: "Alasan order tidak ditemukan atau sudah dinonaktifkan." };
  }
  if (!(allowedCategories as readonly string[]).includes(row.category)) {
    return { ok: false, error: "Kategori alasan tidak sesuai dengan status yang dipilih." };
  }
  return { ok: true, reasonId: Number(row.id), label: row.label };
}
