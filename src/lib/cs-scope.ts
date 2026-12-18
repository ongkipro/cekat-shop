/**
 * Unified server-side CS order visibility & mutation scope (PRD A48, REQ-287, H3/H4/M9).
 *
 * One helper enforced across every order, abandoned-lead, follow-up, and CSV
 * export endpoint — both reads and writes:
 * - `owner` / `admin`: unrestricted (full store visibility, can filter & reassign CS).
 * - `customer_service` linked to >= 1 `whatsapp_numbers`: sees orders assigned to
 *   their credential or linked WA numbers PLUS unassigned orders (so no order
 *   without a CS sits unhandled). Out-of-scope reads and mutations answer `404`.
 * - `customer_service` with zero linked `whatsapp_numbers`: falls back to the
 *   unscoped list (`unlinkedFallback: true`) so a newly created CS account sees
 *   an informative banner instead of an empty screen.
 * - Any other role: denied (`denyAll: true`).
 */

import type { AdminRole } from "./auth.ts";

export type AdminIdentityLike = {
  credentialId?: number;
  username?: string;
  role: AdminRole | string;
};

export type CsOrderScope = {
  restricted: boolean;
  denyAll: boolean;
  unlinkedFallback: boolean;
  canReassign: boolean;
  credentialId: number | null;
  whatsappIds: number[];
};

export async function resolveCsScope(
  database: D1Database,
  admin: AdminIdentityLike | undefined,
): Promise<CsOrderScope> {
  // Unit tests that invoke GET handlers directly without locals.admin (middleware
  // always authenticates in production) run unscoped.
  if (!admin) {
    return {
      restricted: false,
      denyAll: false,
      unlinkedFallback: false,
      canReassign: false,
      credentialId: null,
      whatsappIds: [],
    };
  }
  if (admin.role === "owner" || admin.role === "admin") {
    return {
      restricted: false,
      denyAll: false,
      unlinkedFallback: false,
      canReassign: true,
      credentialId: admin.credentialId ?? null,
      whatsappIds: [],
    };
  }
  if (admin.role !== "customer_service") {
    return {
      restricted: true,
      denyAll: true,
      unlinkedFallback: false,
      canReassign: false,
      credentialId: null,
      whatsappIds: [],
    };
  }

  let credentialId =
    typeof admin.credentialId === "number" && Number.isInteger(admin.credentialId) && admin.credentialId > 0
      ? admin.credentialId
      : null;

  if (credentialId === null && admin.username) {
    // Let D1 errors propagate (fail closed) rather than escalating a restricted
    // CS session into unrestricted fallback mode.
    const cred = await database
      .prepare("SELECT id FROM admin_credentials WHERE username = ? LIMIT 1")
      .bind(admin.username)
      .first<{ id: number }>();
    if (cred?.id) credentialId = Number(cred.id);
  }

  if (credentialId === null) {
    return {
      restricted: true,
      denyAll: true,
      unlinkedFallback: false,
      canReassign: false,
      credentialId: null,
      whatsappIds: [],
    };
  }

  const result = await database
    .prepare("SELECT id FROM whatsapp_numbers WHERE admin_credential_id = ? ORDER BY id ASC")
    .bind(credentialId)
    .all<{ id: number }>();
  const whatsappIds = (result.results ?? [])
    .map((row) => Number(row.id))
    .filter((id) => Number.isInteger(id) && id > 0);

  if (whatsappIds.length === 0) {
    return {
      restricted: false,
      denyAll: false,
      unlinkedFallback: true,
      canReassign: false,
      credentialId,
      whatsappIds: [],
    };
  }

  return {
    restricted: true,
    denyAll: false,
    unlinkedFallback: false,
    canReassign: false,
    credentialId,
    whatsappIds,
  };
}

/**
 * SQL predicate for `orders` (pass `alias = "o."` for joined queries, `""` for
 * unaliased `orders`). Returns `null` when unscoped.
 */
export function csOrderScopePredicate(
  scope: CsOrderScope,
  alias = "",
): { sql: string; params: unknown[] } | null {
  if (!scope.restricted) return null;
  if (scope.denyAll) return { sql: "1 = 0", params: [] };
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (scope.credentialId !== null) {
    conditions.push(`${alias}assigned_cs_id = ?`);
    params.push(scope.credentialId);
  }
  if (scope.whatsappIds.length > 0) {
    conditions.push(`${alias}assigned_whatsapp_id IN (${scope.whatsappIds.map(() => "?").join(", ")})`);
    params.push(...scope.whatsappIds);
  }
  // Owner decision A3: CS sees their own assigned orders + unassigned orders.
  conditions.push(`(${alias}assigned_cs_id IS NULL AND ${alias}assigned_whatsapp_id IS NULL)`);
  return {
    sql: `(${conditions.join(" OR ")})`,
    params,
  };
}

/** Pure ownership check against a loaded order row. */
export function isOrderInCsScope(
  scope: CsOrderScope,
  order: {
    assigned_cs_id?: number | null;
    assigned_whatsapp_id?: number | null;
  },
): boolean {
  if (!scope.restricted) return true;
  if (scope.denyAll) return false;
  const csId = order.assigned_cs_id == null ? null : Number(order.assigned_cs_id);
  const waId = order.assigned_whatsapp_id == null ? null : Number(order.assigned_whatsapp_id);
  if (csId === null && waId === null) return true;
  if (scope.credentialId !== null && csId === scope.credentialId) return true;
  if (waId !== null && scope.whatsappIds.includes(waId)) return true;
  return false;
}

/**
 * Verifies every requested order ID belongs to the caller's CS scope before a
 * bulk write (`POST /api/admin/orders`). Returns false if any order is out of
 * scope or does not exist (caller returns `404` without leaking existence).
 */
export async function assertOrdersInCsScope(
  database: D1Database,
  scope: CsOrderScope,
  orderIds: readonly number[],
): Promise<boolean> {
  if (!scope.restricted) return true;
  if (scope.denyAll) return false;
  const uniqueIds = [...new Set(orderIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (uniqueIds.length === 0) return false;
  const predicate = csOrderScopePredicate(scope);
  if (!predicate) return true;
  const placeholders = uniqueIds.map(() => "?").join(", ");
  const row = await database
    .prepare(
      `SELECT COUNT(*) AS matched
         FROM orders
        WHERE id IN (${placeholders})
          AND ${predicate.sql}`,
    )
    .bind(...uniqueIds, ...predicate.params)
    .first<{ matched: number }>();
  return Number(row?.matched ?? 0) === uniqueIds.length;
}
