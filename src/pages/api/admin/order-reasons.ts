import type { APIRoute } from "astro";
import { jsonError, jsonOk } from "../../../lib/api.ts";
import { getRuntimeEnv } from "../../../lib/env.ts";
import {
  createOrderReason,
  deleteOrDeactivateOrderReason,
  isOrderReasonCategory,
  listOrderReasons,
  OrderReasonConflictError,
  OrderReasonValidationError,
  updateOrderReason,
} from "../../../lib/order-reasons.ts";

export const prerender = false;

function requireOwnerOrAdmin(locals: App.Locals) {
  const role = locals.admin?.role;
  if (!locals.admin || (role !== "owner" && role !== "admin")) {
    return jsonError("Hanya owner dan admin yang dapat mengelola daftar alasan order.", 403);
  }
  return null;
}

/**
 * GET is accessible to owner, admin, and customer_service (so CS can pick
 * structured reasons in Order Detail and filter /admin/orders). Writes stay
 * strictly restricted to owner and admin.
 */
export const GET: APIRoute = async ({ locals, url }) => {
  const role = locals.admin?.role;
  if (!locals.admin || (role !== "owner" && role !== "admin" && role !== "customer_service")) {
    return jsonError("Tidak memiliki akses daftar alasan order.", 403);
  }
  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) return jsonError("Database belum tersedia.", 503);

  try {
    const rawCat = String(url.searchParams.get("category") || "").trim().toLowerCase();
    const category = rawCat ? (isOrderReasonCategory(rawCat) ? rawCat : null) : undefined;
    if (category === null) {
      return jsonError("Kategori alasan harus closing, cancel, atau lost.", 400);
    }
    const includeInactive =
      url.searchParams.get("include_inactive") === "1" &&
      (role === "owner" || role === "admin");
    const reasons = await listOrderReasons(db, { includeInactive, category });
    return jsonOk({ data: reasons });
  } catch (error) {
    console.error("admin-order-reasons-get-failed", error);
    return jsonError("Gagal memuat daftar alasan order.", 500);
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  const denied = requireOwnerOrAdmin(locals);
  if (denied) return denied;
  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) return jsonError("Database belum tersedia.", 503);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonError("Payload alasan tidak valid.", 400);

  try {
    const created = await createOrderReason(db, {
      label: body.label,
      category: body.category,
      sortOrder: body.sort_order,
    });
    return jsonOk({ message: `Alasan "${created.label}" berhasil ditambahkan.`, data: created }, 201);
  } catch (error) {
    if (error instanceof OrderReasonValidationError) return jsonError(error.message, 400);
    if (error instanceof OrderReasonConflictError) return jsonError(error.message, 409);
    console.error("admin-order-reasons-post-failed", error);
    return jsonError("Gagal menyimpan alasan order.", 500);
  }
};

export const PATCH: APIRoute = async ({ request, locals }) => {
  const denied = requireOwnerOrAdmin(locals);
  if (denied) return denied;
  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) return jsonError("Database belum tersedia.", 503);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonError("Payload perubahan alasan tidak valid.", 400);

  try {
    const id = Number(body.id);
    const updated = await updateOrderReason(db, id, {
      label: body.label,
      isActive: body.is_active,
      sortOrder: body.sort_order,
    });
    if (!updated) return jsonError("Alasan order tidak ditemukan.", 404);
    return jsonOk({ message: "Alasan order berhasil diperbarui.", data: updated });
  } catch (error) {
    if (error instanceof OrderReasonValidationError) return jsonError(error.message, 400);
    if (error instanceof OrderReasonConflictError) return jsonError(error.message, 409);
    console.error("admin-order-reasons-patch-failed", error);
    return jsonError("Gagal memperbarui alasan order.", 500);
  }
};

export const DELETE: APIRoute = async ({ request, locals, url }) => {
  const denied = requireOwnerOrAdmin(locals);
  if (denied) return denied;
  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) return jsonError("Database belum tersedia.", 503);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const id = Number(body?.id ?? url.searchParams.get("id"));

  try {
    const outcome = await deleteOrDeactivateOrderReason(db, id);
    if (outcome.status === "not_found") return jsonError("Alasan order tidak ditemukan.", 404);
    return jsonOk({
      message:
        outcome.status === "deactivated"
          ? "Alasan sudah dipakai di histori order sehingga dinonaktifkan (bukan dihapus)."
          : "Alasan order berhasil dihapus.",
      data: { id, status: outcome.status },
    });
  } catch (error) {
    if (error instanceof OrderReasonValidationError) return jsonError(error.message, 400);
    console.error("admin-order-reasons-delete-failed", error);
    return jsonError("Gagal menghapus alasan order.", 500);
  }
};
