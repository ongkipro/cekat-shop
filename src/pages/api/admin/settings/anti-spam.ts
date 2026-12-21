import type { APIRoute } from "astro";
import { jsonError, jsonOk } from "../../../../lib/api.ts";
import { getRuntimeEnv } from "../../../../lib/env.ts";
import {
  addBlockedPhone,
  AntiSpamValidationError,
  BlockedPhoneConflictError,
  deleteBlockedPhone,
  listBlockedPhones,
  loadCheckoutAntiSpamConfig,
  parseCheckoutAntiSpamInput,
  updateCheckoutAntiSpamConfig,
} from "../../../../lib/checkout-antispam.ts";

export const prerender = false;

function requireOwnerOrAdmin(locals: App.Locals) {
  const role = locals.admin?.role;
  if (!locals.admin || (role !== "owner" && role !== "admin")) {
    return jsonError("Hanya owner dan admin yang dapat mengatur anti-spam checkout.", 403);
  }
  return null;
}

export const GET: APIRoute = async ({ locals, url }) => {
  const denied = requireOwnerOrAdmin(locals);
  if (denied) return denied;
  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) return jsonError("Database belum tersedia.", 503);

  try {
    const search = String(url.searchParams.get("search") || "").trim();
    const [config, blockedPhones] = await Promise.all([
      loadCheckoutAntiSpamConfig(db),
      listBlockedPhones(db, search),
    ]);
    return jsonOk({
      data: {
        config: {
          checkout_min_address_chars: config.minAddressChars,
          checkout_rate_limit_max: config.rateLimitMax,
          checkout_rate_limit_window_min: config.rateLimitWindowMin,
        },
        blocked_phones: blockedPhones,
      },
    });
  } catch (error) {
    console.error("admin-antispam-get-failed", error);
    return jsonError("Gagal memuat pengaturan anti-spam.", 500);
  }
};

export const PATCH: APIRoute = async ({ request, locals }) => {
  const denied = requireOwnerOrAdmin(locals);
  if (denied) return denied;
  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) return jsonError("Database belum tersedia.", 503);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonError("Payload pengaturan tidak valid.", 400);

  try {
    const parsed = parseCheckoutAntiSpamInput(body);
    const saved = await updateCheckoutAntiSpamConfig(db, parsed);
    return jsonOk({
      message: "Aturan anti-spam checkout berhasil disimpan.",
      data: {
        checkout_min_address_chars: saved.minAddressChars,
        checkout_rate_limit_max: saved.rateLimitMax,
        checkout_rate_limit_window_min: saved.rateLimitWindowMin,
      },
    });
  } catch (error) {
    if (error instanceof AntiSpamValidationError) {
      return jsonError(error.message, 400);
    }
    console.error("admin-antispam-patch-failed", error);
    return jsonError("Gagal menyimpan pengaturan anti-spam.", 500);
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  const denied = requireOwnerOrAdmin(locals);
  if (denied) return denied;
  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) return jsonError("Database belum tersedia.", 503);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonError("Payload blokir nomor tidak valid.", 400);

  try {
    const created = await addBlockedPhone(db, {
      phone: String(body.phone || ""),
      reason: typeof body.reason === "string" ? body.reason : "",
      blockedBy: locals.admin?.username || "admin",
    });
    return jsonOk(
      {
        message: `Nomor ${created.phone_normalized} ditambahkan ke daftar blokir.`,
        data: created,
      },
      201,
    );
  } catch (error) {
    if (error instanceof AntiSpamValidationError) {
      return jsonError(error.message, 400);
    }
    if (error instanceof BlockedPhoneConflictError) {
      return jsonError(error.message, 409);
    }
    console.error("admin-antispam-post-failed", error);
    return jsonError("Gagal menambahkan nomor blokir.", 500);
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
    const removed = await deleteBlockedPhone(db, id);
    if (!removed) return jsonError("Nomor blokir tidak ditemukan.", 404);
    return jsonOk({ message: "Nomor berhasil dihapus dari daftar blokir.", data: { id } });
  } catch (error) {
    if (error instanceof AntiSpamValidationError) {
      return jsonError(error.message, 400);
    }
    console.error("admin-antispam-delete-failed", error);
    return jsonError("Gagal menghapus nomor blokir.", 500);
  }
};
