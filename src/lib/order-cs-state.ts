/**
 * Orthogonal CS follow-up and closing state (PRD A48, REQ-281, REQ-282, ADR-039).
 *
 * Single source of truth for SQL predicates and TypeScript derivation so the
 * list filter, API payloads, badges, and analytics always agree.
 *
 * `cs_closing_status` is written ONLY by the explicit CS action endpoint —
 * never by `order-lifecycle.ts` or Mengantar dispatch. Paid or shipped/delivered
 * orders derive as `'closed'` at read time; void/cancelled/returned orders
 * derive as `'void'` and never count as `Closing`.
 */

import type { OrderFollowUp } from "./order-follow-up.ts";

export const CS_CLOSING_STATUSES = ["open", "closed", "lost"] as const;
export type CsClosingStatus = (typeof CS_CLOSING_STATUSES)[number];
export type EffectiveCsClosingStatus = CsClosingStatus | "void";

export const ORDER_FOLLOW_UP_FILTERS = ["all", "unfollowed", "followed"] as const;
export type OrderFollowUpFilter = (typeof ORDER_FOLLOW_UP_FILTERS)[number];

export const ORDER_CS_CLOSING_FILTERS = ["all", "open", "closed", "lost"] as const;
export type OrderCsClosingFilter = (typeof ORDER_CS_CLOSING_FILTERS)[number];

export function isCsClosingStatus(value: unknown): value is CsClosingStatus {
  return typeof value === "string" && (CS_CLOSING_STATUSES as readonly string[]).includes(value);
}

/**
 * SQL predicate: true when at least one `order_follow_ups` step has
 * `completed = 1` (not merely row presence — an undone correction leaves a row
 * with `completed = 0`). Backed by `order_follow_ups_order_completed_idx`.
 */
export function orderFollowedUpSql(orderAlias = "orders"): string {
  return `EXISTS (SELECT 1 FROM order_follow_ups ofu WHERE ofu.order_id = ${orderAlias}.id AND ofu.completed = 1)`;
}

/**
 * SQL predicate: true when an order is void, cancelled, or returned and must
 * never display as active CS work or count as Closing.
 */
export function orderVoidForCsSql(orderAlias = "orders"): string {
  return `(${orderAlias}.stock_restored_at IS NOT NULL OR ${orderAlias}.shipping_status IN ('cancelled', 'returned'))`;
}

/**
 * Derived CS closing state at read time (ADR-039):
 * - void / cancelled / returned -> 'void' (never counts as Closing)
 * - paid / settled / success OR shipped / delivered -> 'closed'
 * - otherwise -> COALESCE(cs_closing_status, 'open')
 */
export function effectiveCsClosingSql(orderAlias = "orders"): string {
  return `(CASE
    WHEN ${orderVoidForCsSql(orderAlias)} THEN 'void'
    WHEN ${orderAlias}.payment_status IN ('paid', 'settled', 'success') OR ${orderAlias}.shipping_status IN ('shipped', 'delivered') THEN 'closed'
    ELSE COALESCE(${orderAlias}.cs_closing_status, 'open')
  END)`;
}

export function isOrderVoidForCs(input: {
  shippingStatus?: string | null;
  stockRestoredAt?: string | null;
}): boolean {
  return Boolean(
    input.stockRestoredAt ||
      input.shippingStatus === "cancelled" ||
      input.shippingStatus === "returned",
  );
}

export function deriveEffectiveCsClosing(input: {
  shippingStatus?: string | null;
  paymentStatus?: string | null;
  stockRestoredAt?: string | null;
  csClosingStatus?: string | null;
}): EffectiveCsClosingStatus {
  if (isOrderVoidForCs(input)) return "void";
  const payment = String(input.paymentStatus || "").toLowerCase();
  const shipping = String(input.shippingStatus || "").toLowerCase();
  if (
    payment === "paid" ||
    payment === "settled" ||
    payment === "success" ||
    shipping === "shipped" ||
    shipping === "delivered"
  ) {
    return "closed";
  }
  return isCsClosingStatus(input.csClosingStatus) ? input.csClosingStatus : "open";
}

export function hasCompletedFollowUp(
  followUps: readonly Pick<OrderFollowUp, "completed">[] | null | undefined,
): boolean {
  if (!Array.isArray(followUps)) return false;
  return followUps.some((entry) => Number(entry.completed) === 1);
}
