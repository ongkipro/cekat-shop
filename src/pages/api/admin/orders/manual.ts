import type { APIRoute } from "astro";
import { jsonError, jsonOk } from "../../../../lib/api.ts";
import { getRuntimeEnv } from "../../../../lib/env.ts";
import { selectQuotedRate } from "../../../../lib/courier-rules.ts";
import {
  isCodBlockedForProvince,
  loadStoreCodDisabledProvinceCodes,
} from "../../../../lib/form-mode.ts";
import {
  DuplicateSubmissionError,
  findOrderVariant,
  OrderInputError,
  persistOrder,
} from "../../../../lib/order-persistence.ts";
import {
  resolveEligibleShippingRates,
  ShippingQuoteError,
} from "../../../../lib/shipping-quote.ts";
import { getProviderConfig } from "../../../../lib/provider-config.ts";
import {
  calculateCodCustomerTotal,
  calculateCodFeeBreakdown,
  normalizePaymentFeeBearer,
} from "../../../../lib/payment-fee-policy.ts";
import { isValidWa62, normalizePhone } from "../../../../lib/validation.ts";
import { SOURCE_PAGE_PATH_MANUAL } from "../../../../lib/source-slug.ts";
import { isPhoneBlocked } from "../../../../lib/checkout-antispam.ts";
import { sanitizeOrderCsNote } from "../../../../lib/order-reasons.ts";
import { formatWhatsappDisplay } from "../../../../lib/whatsapp-numbers.ts";
import type { CsAssignmentDecision } from "../../../../lib/cs-assignment.ts";
import { scheduleOrderCreated } from "../../../../plugins/registry.ts";
import { scheduleReceiverPerformanceRefresh } from "../../../../lib/rts-scoring.ts";
import { scheduleCodPurchase } from "../../../../lib/paid-order-purchase.ts";

export const prerender = false;

const ALLOWED_ROLES = new Set(["owner", "admin", "customer_service"]);
const MANUAL_PAYMENT_METHODS = new Set(["cod", "manual_transfer"]);

function requireManualOrderAccess(locals: App.Locals) {
  if (!locals.admin || !ALLOWED_ROLES.has(locals.admin.role)) {
    return jsonError("Tidak memiliki akses untuk membuat pesanan manual.", 403);
  }
  return null;
}

type ManualCsOptionRow = {
  id: number;
  label: string | null;
  phone: string;
  admin_credential_id: number | null;
  admin_username: string | null;
  is_active: number;
};

async function loadCsAssignmentByWhatsappId(
  db: D1Database,
  waId: number,
): Promise<CsAssignmentDecision | null> {
  const row = await db
    .prepare(
      `SELECT w.id, w.label, w.phone, w.admin_credential_id, c.username AS admin_username
         FROM whatsapp_numbers w
         LEFT JOIN admin_credentials c ON c.id = w.admin_credential_id
        WHERE w.id = ? AND w.is_active = 1
        LIMIT 1`,
    )
    .bind(waId)
    .first<ManualCsOptionRow>();
  if (!row) return null;
  return {
    whatsappId: Number(row.id),
    csId: row.admin_credential_id == null ? null : Number(row.admin_credential_id),
    csName: row.label || row.admin_username || formatWhatsappDisplay(row.phone),
    phone: row.phone,
    overflow: false,
  };
}

async function loadDefaultCsAssignmentForOperator(
  db: D1Database,
  credentialId: number | null | undefined,
): Promise<CsAssignmentDecision | null> {
  if (!credentialId || credentialId <= 0) return null;
  const row = await db
    .prepare(
      `SELECT w.id, w.label, w.phone, w.admin_credential_id, c.username AS admin_username
         FROM whatsapp_numbers w
         LEFT JOIN admin_credentials c ON c.id = w.admin_credential_id
        WHERE w.admin_credential_id = ? AND w.is_active = 1
        ORDER BY w.id ASC
        LIMIT 1`,
    )
    .bind(credentialId)
    .first<ManualCsOptionRow>();
  if (!row) return null;
  return {
    whatsappId: Number(row.id),
    csId: Number(credentialId),
    csName: row.label || row.admin_username || formatWhatsappDisplay(row.phone),
    phone: row.phone,
    overflow: false,
  };
}

/**
 * Returns active variants, store bank accounts, CS delegation options, and
 * COD fee policy needed to render the Manual Order dialog cleanly for all
 * permitted roles (including `customer_service`, who cannot read `/api/admin/products`).
 */
export const GET: APIRoute = async ({ locals }) => {
  const denied = requireManualOrderAccess(locals);
  if (denied) return denied;

  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) return jsonError("Database order belum tersedia.", 503);

  try {
    const role = locals.admin!.role;
    const canSelectCs = role === "owner" || role === "admin";
    const [storeRow, variantsRes, banksRes, csRes, providerCfg] = await Promise.all([
      db
        .prepare("SELECT id, cod_fee_bearer FROM stores ORDER BY id LIMIT 1")
        .first<{ id: number; cod_fee_bearer: string | null }>(),
      db
        .prepare(
          `SELECT pv.id, pv.product_id, pv.title AS variant_title, pv.sku, pv.price, pv.weight_grams,
                  p.title AS product_title, p.slug AS product_slug
             FROM product_variants pv
             INNER JOIN products p ON p.id = pv.product_id
            WHERE p.is_active = 1 AND pv.is_active = 1
            ORDER BY p.title ASC, pv.id ASC
            LIMIT 400`,
        )
        .all<{
          id: number;
          product_id: number;
          variant_title: string;
          sku: string;
          price: number;
          weight_grams: number | null;
          product_title: string;
          product_slug: string;
        }>(),
      db
        .prepare(
          `SELECT id, bank_code, account_holder, account_number
             FROM seller_bank_accounts
            WHERE is_active = 1
            ORDER BY id ASC
            LIMIT 20`,
        )
        .all<{ id: number; bank_code: string; account_holder: string; account_number: string }>(),
      canSelectCs
        ? db
            .prepare(
              `SELECT w.id, w.label, w.phone, w.admin_credential_id, w.is_active, c.username AS admin_username
                 FROM whatsapp_numbers w
                 LEFT JOIN admin_credentials c ON c.id = w.admin_credential_id
                WHERE w.is_active = 1
                ORDER BY w.id ASC`,
            )
            .all<ManualCsOptionRow>()
        : locals.admin?.credentialId
          ? db
              .prepare(
                `SELECT w.id, w.label, w.phone, w.admin_credential_id, w.is_active, c.username AS admin_username
                   FROM whatsapp_numbers w
                   LEFT JOIN admin_credentials c ON c.id = w.admin_credential_id
                  WHERE w.admin_credential_id = ? AND w.is_active = 1
                  ORDER BY w.id ASC`,
              )
              .bind(locals.admin.credentialId)
              .all<ManualCsOptionRow>()
          : Promise.resolve({ results: [] as ManualCsOptionRow[] }),
      getProviderConfig(db, locals),
    ]);

    const csOptions = (csRes.results ?? []).map((row) => ({
      id: Number(row.id),
      label: row.label || row.admin_username || formatWhatsappDisplay(row.phone),
      phone: row.phone,
    }));

    return jsonOk({
      data: {
        variants: (variantsRes.results ?? []).map((v) => ({
          id: Number(v.id),
          product_id: Number(v.product_id),
          product_title: v.product_title,
          variant_title: v.variant_title,
          sku: v.sku,
          price: Number(v.price),
          weight_grams: Number(v.weight_grams || 200),
        })),
        bank_accounts: (banksRes.results ?? []).map((b) => ({
          id: Number(b.id),
          bank_code: b.bank_code,
          account_holder: b.account_holder,
          account_number: b.account_number,
        })),
        cs_options: csOptions,
        can_select_cs: canSelectCs,
        default_whatsapp_id: !canSelectCs && csOptions.length > 0 ? csOptions[0].id : null,
        cod_fee_bearer: normalizePaymentFeeBearer(storeRow?.cod_fee_bearer),
        mengantar_configured: Boolean(providerCfg.mengantar.apiKey),
      },
    });
  } catch (error) {
    console.error("admin-manual-order-get-failed", error);
    return jsonError("Gagal memuat data formulir pesanan manual.", 500);
  }
};

/**
 * Server-authoritative manual order quote (`action: "quote"`) and creation
 * (`action: "create"`, default). Never trusts client prices or shipping totals
 * (AGENTS.md §3 Commerce invariant; PRD A49, REQ-291).
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const denied = requireManualOrderAccess(locals);
  if (denied) return denied;

  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) return jsonError("Database order belum tersedia.", 503);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonError("Payload pesanan manual tidak valid.", 400);

  const action = String(body.action || "create").trim().toLowerCase();
  const variantKey = String(body.variant_id || "").trim();
  const quantity = Number(body.quantity || 1);
  const paymentMethod = String(body.payment_method || "cod").trim().toLowerCase();
  const destinationAreaId = String(body.destination_area_id || "").trim();
  const province = String(body.province || "").trim();

  if (!variantKey || variantKey.length > 120) {
    return jsonError("Varian produk wajib dipilih.", 422);
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    return jsonError("Jumlah produk harus antara 1 sampai 50.", 422);
  }
  if (!MANUAL_PAYMENT_METHODS.has(paymentMethod)) {
    return jsonError("Metode pembayaran manual hanya mendukung COD atau Transfer Manual.", 422);
  }

  const variant = await findOrderVariant(db, variantKey);
  if (!variant) {
    return jsonError("Varian produk tidak ditemukan atau nonaktif.", 422);
  }

  const storeRow = await db
    .prepare("SELECT id, cod_fee_bearer FROM stores ORDER BY id LIMIT 1")
    .first<{ id: number; cod_fee_bearer: string | null }>();
  if (!storeRow) return jsonError("Store belum dikonfigurasi.", 503);
  const codFeeBearer = normalizePaymentFeeBearer(storeRow.cod_fee_bearer);

  // Check COD province policy identically to public checkout.
  const disabledProvinces = await loadStoreCodDisabledProvinceCodes(db);
  if (province && isCodBlockedForProvince(paymentMethod, province, disabledProvinces)) {
    return jsonError(
      "COD tidak tersedia untuk provinsi tujuan ini. Gunakan Transfer Manual.",
      422,
      { code: "COD_DISABLED_FOR_REGION" },
    );
  }

  // ── Quote preview (authoritative server pricing + Mengantar rates) ──────
  if (action === "quote") {
    if (!destinationAreaId) {
      return jsonError("Pilih kecamatan tujuan terlebih dahulu untuk cek ongkir.", 422);
    }
    try {
      const quoted = await resolveEligibleShippingRates(db, locals, {
        destinationId: destinationAreaId,
        destinationProvince: province,
        variantKey,
        quantity,
        paymentMethod: paymentMethod as "cod" | "manual_transfer",
      });
      const unitPrice = Number(variant.price);
      const subtotal = unitPrice * quantity;
      const phoneWarning = body.customer_phone
        ? await isPhoneBlocked(db, String(body.customer_phone))
        : false;
      return jsonOk({
        data: {
          unit_price: unitPrice,
          subtotal,
          warehouse_id: quoted.warehouse?.id ?? null,
          cod_fee_bearer: codFeeBearer,
          phone_blocked_warning: phoneWarning,
          rates: quoted.rates.map((r, index) => {
            const shippingCost = Math.max(0, Math.round(Number(r.price) || 0));
            const orderAmount = subtotal + shippingCost;
            const codFee =
              paymentMethod === "cod"
                ? calculateCodFeeBreakdown(orderAmount)
                : calculateCodFeeBreakdown(0);
            const totalAmount =
              paymentMethod === "cod"
                ? calculateCodCustomerTotal(orderAmount, codFeeBearer)
                : orderAmount;
            return {
              courier_service_id: index + 1,
              courier_code: r.courier_code,
              courier_service: r.courier_service,
              shipping_cost: shippingCost,
              etd: r.estimated_days || "",
              cod_service_fee: codFee.serviceFee,
              cod_service_fee_vat: codFee.vat,
              total_amount: totalAmount,
            };
          }),
        },
      });
    } catch (error) {
      if (error instanceof ShippingQuoteError) {
        return jsonError(error.message, error.status, { code: error.code });
      }
      console.error("admin-manual-order-quote-failed", error);
      return jsonError("Gagal menghitung tarif ongkir dari server.", 502);
    }
  }

  // ── Create manual order ─────────────────────────────────────────────────
  const submitToken = String(body.submit_token || "").trim();
  const customerName = String(body.customer_name || "").trim();
  const customerPhone = normalizePhone(String(body.customer_phone || ""));
  const address = String(body.address || "").trim();
  const city = String(body.city || "").trim();
  const district = String(body.district || "").trim();
  const postalCode = String(body.postal_code || "").trim();
  const courierCode = String(body.courier_code || "").trim();
  const courierService = String(body.courier_service || "").trim();
  const sellerBankAccountId = body.seller_bank_account_id ? Number(body.seller_bank_account_id) : undefined;
  const csNote = sanitizeOrderCsNote(body.cs_note);

  if (submitToken.length < 16 || submitToken.length > 120) {
    return jsonError("Token submit tidak valid.", 422);
  }
  if (customerName.length < 2 || customerName.length > 100) {
    return jsonError("Nama pembeli harus berisi 2–100 karakter.", 422);
  }
  if (!isValidWa62(customerPhone)) {
    return jsonError("Nomor WhatsApp pembeli tidak valid. Contoh: 081234567890", 422);
  }
  if (address.length < 10 || address.length > 500) {
    return jsonError("Alamat lengkap harus berisi 10–500 karakter.", 422);
  }
  if (province.length < 2 || city.length < 2 || district.length < 2) {
    return jsonError("Provinsi, kota, dan kecamatan tujuan wajib diisi.", 422);
  }
  if (postalCode && !/^\d{5}$/.test(postalCode)) {
    return jsonError("Kode pos harus 5 digit angka.", 422);
  }
  if (!destinationAreaId || !courierCode || !courierService) {
    return jsonError("Pilih kecamatan tujuan dan layanan kurir terlebih dahulu.", 422);
  }
  if (paymentMethod === "manual_transfer" && (!sellerBankAccountId || !Number.isInteger(sellerBankAccountId) || sellerBankAccountId <= 0)) {
    return jsonError("Pilih rekening bank tujuan untuk Transfer Manual.", 422);
  }

  // Server-authoritative shipping quote — ignores any browser-supplied price.
  let shippingCost = 0;
  let resolvedCourierCode = courierCode;
  let resolvedCourierService = courierService;
  let resolvedWarehouseId: number | undefined;
  try {
    const quoted = await resolveEligibleShippingRates(db, locals, {
      destinationId: destinationAreaId,
      destinationProvince: province,
      variantKey,
      quantity,
      paymentMethod: paymentMethod as "cod" | "manual_transfer",
    });
    const rawServiceId = Number(body.courier_service_id);
    const courierServiceId =
      Number.isInteger(rawServiceId) && rawServiceId > 0 ? rawServiceId : undefined;
    const selected =
      selectQuotedRate(quoted.rates, courierCode, courierServiceId) ??
      quoted.rates.find(
        (r) =>
          r.courier_code.toLowerCase() === courierCode.toLowerCase() &&
          r.courier_service.toLowerCase() === courierService.toLowerCase(),
      );
    if (!selected) {
      return jsonError(
        "Layanan kurir yang dipilih tidak tersedia untuk tujuan ini. Muat ulang tarif ongkir.",
        422,
        { code: "SHIPPING_RATE_UNAVAILABLE" },
      );
    }
    shippingCost = Math.max(0, Math.round(Number(selected.price) || 0));
    resolvedCourierCode = selected.courier_code;
    resolvedCourierService = selected.courier_service;
    resolvedWarehouseId = quoted.warehouse?.id;
  } catch (error) {
    if (error instanceof ShippingQuoteError) {
      return jsonError(error.message, error.status, { code: error.code });
    }
    console.error("admin-manual-order-shipping-failed", error);
    return jsonError("Gagal memverifikasi tarif kurir di server.", 502);
  }

  // CS delegation policy:
  // - `customer_service` with a linked active WA number is assigned to self
  //   (cannot forge another CS's ID); an unlinked CS leaves the order
  //   unassigned (`null`) so it remains visible in their inbox under REQ-287
  //   instead of being routed to another CS (review A10).
  // - `owner`/`admin` may pick a specific active WA number or leave `"auto"`
  //   (undefined -> standard WIB quota rotation).
  const role = locals.admin!.role;
  let explicitCsAssignment: CsAssignmentDecision | null | undefined = undefined;
  if (role === "customer_service") {
    const ownCs = await loadDefaultCsAssignmentForOperator(db, locals.admin?.credentialId);
    explicitCsAssignment = ownCs ?? null;
  } else {
    const rawWaId = body.assigned_whatsapp_id;
    if (rawWaId !== undefined && rawWaId !== null && rawWaId !== "" && rawWaId !== "auto") {
      const waId = Number(rawWaId);
      if (!Number.isInteger(waId) || waId <= 0) {
        return jsonError("Pilihan CS delegasi tidak valid.", 400);
      }
      const chosen = await loadCsAssignmentByWhatsappId(db, waId);
      if (!chosen) {
        return jsonError("Nomor WhatsApp CS yang dipilih tidak ditemukan atau nonaktif.", 404);
      }
      explicitCsAssignment = chosen;
    }
  }

  try {
    const phoneBlockedWarning = await isPhoneBlocked(db, customerPhone);
    const persisted = await persistOrder(db, {
      submitToken,
      customerName,
      customerPhone,
      address,
      province,
      city,
      district,
      postalCode: postalCode || undefined,
      variantKey,
      quantity,
      shippingCost,
      paymentMethod: paymentMethod as "cod" | "manual_transfer",
      sellerBankAccountId: paymentMethod === "manual_transfer" ? sellerBankAccountId : undefined,
      warehouseId: resolvedWarehouseId,
      destinationAreaId,
      courierCode: resolvedCourierCode,
      courierService: resolvedCourierService,
      sourcePagePath: SOURCE_PAGE_PATH_MANUAL,
      sourceHost: new URL(request.url).hostname,
      explicitCsAssignment,
    });

    if (persisted.created) {
      if (csNote) {
        try {
          await db
            .prepare("UPDATE orders SET cs_note = ? WHERE id = ?")
            .bind(csNote, persisted.id)
            .run();
        } catch (noteError) {
          console.error("admin-manual-order-cs-note-failed", {
            orderId: persisted.id,
            error: noteError instanceof Error ? noteError.message : String(noteError),
          });
        }
      }
      scheduleOrderCreated(db, persisted.id, locals);
      scheduleReceiverPerformanceRefresh(db, persisted.orderNumber, customerPhone, locals);
      scheduleCodPurchase(db, locals, persisted.id, paymentMethod as "cod" | "manual_transfer");
    }

    return jsonOk(
      {
        message: persisted.created
          ? `Pesanan manual ${persisted.orderNumber} berhasil dibuat (status pending, belum dikirim ke Mengantar).`
          : `Pesanan ${persisted.orderNumber} sudah tercatat sebelumnya.`,
        data: {
          id: persisted.id,
          order_number: persisted.orderNumber,
          unit_price: persisted.unitPrice,
          shipping_cost: shippingCost,
          cod_service_fee: persisted.codServiceFee,
          cod_service_fee_vat: persisted.codServiceFeeVat,
          total_amount: persisted.totalAmount,
          assigned_cs_name: persisted.assignedCsName ?? null,
          assigned_whatsapp_id: persisted.assignedWhatsappId ?? null,
          created: persisted.created,
          phone_blocked_warning: phoneBlockedWarning,
        },
      },
      persisted.created ? 201 : 200,
    );
  } catch (error) {
    if (error instanceof OrderInputError) {
      return jsonError(error.message, 422, { code: "ORDER_INPUT_ERROR" });
    }
    if (error instanceof DuplicateSubmissionError) {
      return jsonError("Pesanan duplikat terdeteksi. Muat ulang halaman.", 409, {
        code: "DUPLICATE_SUBMISSION",
      });
    }
    console.error("admin-manual-order-create-failed", error);
    return jsonError("Gagal menyimpan pesanan manual.", 500);
  }
};
