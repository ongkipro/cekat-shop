/**
 * Server-side CS delegation & WIB daily lead cap (PRD A48, REQ-284, REQ-285, ADR-037).
 *
 * Key invariants:
 * - Runs inside `src/lib/order-persistence.ts` so every checkout path
 *   (`submit-order`, `submit-middle-order`, `record-abandoned-order`,
 *   `/api/v1/checkout`) shares one assignment rule.
 * - Real orders ONLY (`shipping_status <> 'abandoned'`) count against the
 *   WIB (`UTC+7`) daily quota; abandoned leads get assigned without burning
 *   quota and keep their assignment on conversion.
 * - Uses one grouped indexed range query (`WHERE assigned_whatsapp_id IN (...)
 *   AND shipping_status <> 'abandoned' AND created_at >= ? GROUP BY ...`) backed
 *   by `orders_assigned_wa_created_idx (assigned_whatsapp_id, created_at)`.
 * - Fail-open for revenue: when all primary and backup slots hit their cap,
 *   assigns the least-loaded primary slot anyway and sets `overflow = true` —
 *   never rejects a checkout.
 */

import { INSIGHTS_TIMEZONE } from "./insights-period.ts";
import { formatWhatsappDisplay } from "./whatsapp-numbers.ts";

export type CsSlotCandidate = {
  id: number;
  label: string;
  phone: string;
  admin_credential_id: number | null;
  admin_username: string | null;
  daily_lead_limit: number;
  is_backup: boolean;
};

export type CsAssignmentDecision = {
  whatsappId: number;
  csId: number | null;
  csName: string;
  phone: string;
  overflow: boolean;
};

/**
 * Start of the current Asia/Jakarta (WIB, UTC+7) calendar day as a UTC ISO-8601
 * string (`YYYY-MM-DDTHH:mm:ss.sssZ`), suitable for direct lexicographic index
 * comparisons against `orders.created_at`.
 */
export function wibDayStartUtcIso(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: INSIGHTS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  // Asia/Jakarta is permanently UTC+7 (no DST).
  return new Date(`${year}-${month}-${day}T00:00:00.000+07:00`).toISOString();
}

function pickLeastLoaded(
  candidates: readonly CsSlotCandidate[],
  todayCounts: ReadonlyMap<number, number>,
): CsSlotCandidate {
  const sorted = [...candidates].sort((left, right) => {
    const countDiff = (todayCounts.get(left.id) ?? 0) - (todayCounts.get(right.id) ?? 0);
    return countDiff !== 0 ? countDiff : left.id - right.id;
  });
  return sorted[0];
}

function displayCsName(slot: CsSlotCandidate): string {
  return slot.label.trim() || slot.admin_username?.trim() || formatWhatsappDisplay(slot.phone);
}

/**
 * Pure slot selector:
 * 1. Eligible primary slots (`daily_lead_limit === 0 || todayCount < daily_lead_limit`), least loaded.
 * 2. Eligible backup slots (`is_backup = true`), least loaded.
 * 3. Fail-open overflow: least-loaded slot in primary pool (or backup pool if primary is empty) with `overflow = true`.
 */
export function pickCsSlot(input: {
  primaryPool: readonly CsSlotCandidate[];
  backupPool: readonly CsSlotCandidate[];
  todayCounts: ReadonlyMap<number, number>;
}): CsAssignmentDecision | null {
  const { primaryPool, backupPool, todayCounts } = input;
  const underCap = (slot: CsSlotCandidate) =>
    slot.daily_lead_limit <= 0 || (todayCounts.get(slot.id) ?? 0) < slot.daily_lead_limit;

  const eligiblePrimary = primaryPool.filter(underCap);
  if (eligiblePrimary.length > 0) {
    const picked = pickLeastLoaded(eligiblePrimary, todayCounts);
    return {
      whatsappId: picked.id,
      csId: picked.admin_credential_id,
      csName: displayCsName(picked),
      phone: picked.phone,
      overflow: false,
    };
  }

  const eligibleBackup = backupPool.filter(underCap);
  if (eligibleBackup.length > 0) {
    const picked = pickLeastLoaded(eligibleBackup, todayCounts);
    return {
      whatsappId: picked.id,
      csId: picked.admin_credential_id,
      csName: displayCsName(picked),
      phone: picked.phone,
      overflow: false,
    };
  }

  const fallbackPool = primaryPool.length > 0 ? primaryPool : backupPool;
  if (fallbackPool.length === 0) return null;
  const picked = pickLeastLoaded(fallbackPool, todayCounts);
  return {
    whatsappId: picked.id,
    csId: picked.admin_credential_id,
    csName: displayCsName(picked),
    phone: picked.phone,
    overflow: true,
  };
}

/**
 * Real-time WIB daily order counts per WhatsApp number in ONE grouped indexed
 * query (`orders_assigned_wa_created_idx`). Excludes `abandoned` leads so
 * abandoned captures never consume CS daily quota (PRD A48 / ADR-037).
 */
export async function loadTodayWibCounts(
  database: D1Database,
  whatsappIds: readonly number[],
  now: Date = new Date(),
): Promise<Map<number, number>> {
  const counts = new Map<number, number>();
  const uniqueIds = [...new Set(whatsappIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (uniqueIds.length === 0) return counts;
  const dayStart = wibDayStartUtcIso(now);
  const placeholders = uniqueIds.map(() => "?").join(", ");
  const result = await database
    .prepare(
      `SELECT assigned_whatsapp_id, COUNT(*) AS cnt
         FROM orders
        WHERE assigned_whatsapp_id IN (${placeholders})
          AND shipping_status <> 'abandoned'
          AND created_at >= ?
        GROUP BY assigned_whatsapp_id`,
    )
    .bind(...uniqueIds, dayStart)
    .all<{ assigned_whatsapp_id: number; cnt: number }>();
  for (const row of result.results ?? []) {
    counts.set(Number(row.assigned_whatsapp_id), Number(row.cnt) || 0);
  }
  return counts;
}

/**
 * Resolves the CS/WhatsApp assignment for a product (or global pool when
 * unassigned). For multi-item orders, pass the first item's product id (or
 * null if items span multiple products with conflicting pools).
 *
 * Fail-open: returns null rather than throwing if no active numbers exist.
 */
export async function resolveCsAssignment(
  database: D1Database,
  productIds: readonly number[],
  now: Date = new Date(),
): Promise<CsAssignmentDecision | null> {
  const activeResult = await database
    .prepare(
      `SELECT w.id, w.label, w.phone, w.admin_credential_id,
              w.daily_lead_limit, w.is_backup,
              c.username AS admin_username
         FROM whatsapp_numbers w
         LEFT JOIN admin_credentials c ON c.id = w.admin_credential_id
        WHERE w.is_active = 1
        ORDER BY w.id ASC`,
    )
    .all<{
      id: number;
      label: string;
      phone: string;
      admin_credential_id: number | null;
      daily_lead_limit: number;
      is_backup: number;
      admin_username: string | null;
    }>();
  const activeSlots: CsSlotCandidate[] = (activeResult.results ?? []).map((row) => ({
    id: Number(row.id),
    label: String(row.label ?? ""),
    phone: String(row.phone),
    admin_credential_id: row.admin_credential_id == null ? null : Number(row.admin_credential_id),
    admin_username: row.admin_username ? String(row.admin_username) : null,
    daily_lead_limit: Math.max(0, Number(row.daily_lead_limit) || 0),
    is_backup: Number(row.is_backup) === 1,
  }));
  if (activeSlots.length === 0) return null;

  const uniqueProductIds = [...new Set(productIds.filter((id) => Number.isInteger(id) && id > 0))];
  let assignedIds = new Set<number>();
  if (uniqueProductIds.length > 0) {
    // Multi-item rule (REQ-284 / M9): check the first item's product pool; if
    // multiple distinct products disagree on explicit assignments, fall back to
    // the global active non-backup pool.
    const placeholders = uniqueProductIds.map(() => "?").join(", ");
    const mapResult = await database
      .prepare(
        `SELECT product_id, whatsapp_number_id
           FROM product_cs_assignments
          WHERE product_id IN (${placeholders})`,
      )
      .bind(...uniqueProductIds)
      .all<{ product_id: number; whatsapp_number_id: number }>();
    const byProduct = new Map<number, Set<number>>();
    for (const row of mapResult.results ?? []) {
      const pid = Number(row.product_id);
      const wid = Number(row.whatsapp_number_id);
      const set = byProduct.get(pid) ?? new Set<number>();
      set.add(wid);
      byProduct.set(pid, set);
    }
    const firstPool = byProduct.get(uniqueProductIds[0]) ?? new Set<number>();
    const poolsDisagree =
      uniqueProductIds.length > 1 &&
      uniqueProductIds.slice(1).some((pid) => {
        const other = byProduct.get(pid) ?? new Set<number>();
        if (other.size !== firstPool.size) return true;
        for (const wid of firstPool) if (!other.has(wid)) return true;
        return false;
      });
    if (!poolsDisagree) {
      assignedIds = firstPool;
    }
  }

  const productAssignedSlots =
    assignedIds.size > 0
      ? activeSlots.filter((slot) => assignedIds.has(slot.id))
      : [];

  const nonBackupGlobal = activeSlots.filter((slot) => !slot.is_backup);
  const primaryPool =
    productAssignedSlots.length > 0
      ? productAssignedSlots
      : nonBackupGlobal.length > 0
        ? nonBackupGlobal
        : activeSlots;

  const primaryIdSet = new Set(primaryPool.map((slot) => slot.id));
  const backupPool = activeSlots.filter((slot) => slot.is_backup && !primaryIdSet.has(slot.id));

  const candidateIds = [...primaryPool, ...backupPool].map((slot) => slot.id);
  const todayCounts = await loadTodayWibCounts(database, candidateIds, now);
  return pickCsSlot({ primaryPool, backupPool, todayCounts });
}
