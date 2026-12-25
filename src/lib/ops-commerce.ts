/**
 * Read-only Operations API commerce facts (PRD A50 / A-466a):
 * - `GET /api/ops/v1/catalog?sku=<sku>` (`ops:catalog:read`)
 * - `POST /api/ops/v1/quote` (`ops:catalog:read`)
 *
 * Supplies authoritative server-side SKU prices and COD shipping rates for
 * trusted server-to-server callers (e.g. Csai inbox quick actions / TASK-058).
 * Never accepts client amounts, never creates orders, and never books shipments.
 * Order creation (`POST /api/ops/v1/chat-orders`) remains deferred to A-466b.
 */
import type { APIRoute } from "astro";
import { z } from "zod";
import { indonesiaDistricts } from "../data/indonesia-districts.ts";
import { hashApiKeySecret as sha256Hex } from "./developer-api-keys.ts";
import { loadStoreCodDisabledProvinceCodes } from "./form-mode.ts";
import {
  resolveProviderDestinations,
  type ProviderLocationsPayload,
} from "./location-search.ts";
import { resolveMengantarArea } from "./mengantar-areas.ts";
import { MengantarClient } from "./mengantar-client.ts";
import { opsError, opsJson, validateOpsRequest } from "./ops-api.ts";
import {
  calculateCodCustomerTotal,
  normalizePaymentFeeBearer,
} from "./payment-fee-policy.ts";
import { isProvinceExcluded, normalizeProvinceCode } from "./province.ts";
import { getProviderConfig } from "./provider-config.ts";
import {
  resolveEligibleShippingRates,
  ShippingQuoteError,
} from "./shipping-quote.ts";

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

const cleanLabel = z
  .string()
  .trim()
  .min(2)
  .max(120)
  .refine((value) => !CONTROL_CHAR_RE.test(value), "Karakter kontrol tidak diizinkan.");

export const opsCommerceQuoteSchema = z
  .object({
    variant_id: z.number().int().positive(),
    quantity: z.number().int().min(1).max(100),
    district: cleanLabel,
    city: cleanLabel,
    province: cleanLabel,
    payment_method: z.literal("cod"),
  })
  .strict();

export type OpsCommerceQuoteInput = z.infer<typeof opsCommerceQuoteSchema>;

export type OpsCatalogItem = {
  variant_id: number;
  sku: string;
  product: string;
  variant: string;
  unit_price: number;
  compare_price: number | null;
  weight_grams: number | null;
};

export type OpsQuoteRate = {
  warehouse_id: number | null;
  courier: string;
  service: string;
  unit_price: number;
  subtotal: number;
  shipping: number;
  buyer_cod_fee: number;
  total: number;
  route_id: string;
  quote_id: string;
  estimated_days: string;
};

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function invalidInputResponse() {
  return opsError(
    "Periksa pilihan produk, wilayah, dan parameter permintaan.",
    422,
    "INVALID_INPUT",
  );
}

/** Look up one unique active variant by exact SKU (never inactive or ambiguous). */
export async function lookupOpsCatalogBySku(
  db: D1Database,
  rawSku: string | null,
): Promise<
  | { ok: true; item: OpsCatalogItem }
  | { ok: false; status: number; code: string; message: string }
> {
  const sku = rawSku?.trim() ?? "";
  if (!sku || sku.length > 120 || CONTROL_CHAR_RE.test(sku)) {
    return {
      ok: false,
      status: 422,
      code: "INVALID_INPUT",
      message: "Parameter sku wajib diisi (1–120 karakter valid).",
    };
  }

  const { results } = await db
    .prepare(
      `SELECT pv.id AS variant_id,
              pv.sku,
              p.title AS product,
              pv.title AS variant,
              pv.price AS unit_price,
              pv.compare_price,
              pv.weight_grams
         FROM product_variants pv
         INNER JOIN products p ON pv.product_id = p.id
        WHERE pv.sku = ?
          AND p.is_active = 1
          AND pv.is_active = 1
        LIMIT 2`,
    )
    .bind(sku)
    .all<{
      variant_id: number | string;
      sku: string;
      product: string;
      variant: string;
      unit_price: number | string;
      compare_price: number | string | null;
      weight_grams: number | string | null;
    }>();

  if ((results ?? []).length !== 1) {
    return {
      ok: false,
      status: 422,
      code: "SKU_UNRESOLVED",
      message: "SKU tidak unik atau tidak tersedia.",
    };
  }

  const row = results[0];
  const variantId = Number(row.variant_id);
  const unitPrice = Number(row.unit_price);
  const comparePrice =
    row.compare_price === null || row.compare_price === undefined
      ? null
      : Number(row.compare_price);
  const weightGrams =
    row.weight_grams === null || row.weight_grams === undefined
      ? null
      : Number(row.weight_grams);

  if (
    !isSafeNonNegativeInt(variantId) ||
    variantId < 1 ||
    !isSafeNonNegativeInt(unitPrice) ||
    (comparePrice !== null && !isSafeNonNegativeInt(comparePrice)) ||
    (weightGrams !== null && !isSafeNonNegativeInt(weightGrams))
  ) {
    return {
      ok: false,
      status: 503,
      code: "COMMERCE_UNAVAILABLE",
      message: "Data harga katalog tidak valid.",
    };
  }

  return {
    ok: true,
    item: {
      variant_id: variantId,
      sku: String(row.sku),
      product: String(row.product),
      variant: String(row.variant),
      unit_price: unitPrice,
      compare_price: comparePrice,
      weight_grams: weightGrams,
    },
  };
}

/**
 * Quote authoritative COD shipping rates and totals for one active variant and
 * exact Indonesian district/city/province. Produces the A-466 comparison
 * fingerprint (`route_id`, `quote_id`) verified by Csai's reader client.
 */
export async function quoteOpsCodShipping(
  db: D1Database,
  locals: App.Locals,
  input: OpsCommerceQuoteInput,
): Promise<{ destinationId: string; rates: OpsQuoteRate[] }> {
  const code = normalizeProvinceCode(input.province);
  if (
    !code ||
    !indonesiaDistricts.some(
      ([d, c, p]) =>
        d === input.district && c === input.city && p === input.province,
    )
  ) {
    throw new ShippingQuoteError(
      "Pilih kecamatan, kota, dan provinsi yang tepat.",
      "REGION_REQUIRED",
      422,
    );
  }
  if (isProvinceExcluded(code, await loadStoreCodDisabledProvinceCodes(db))) {
    throw new ShippingQuoteError("COD tidak tersedia.", "COD_UNAVAILABLE", 422);
  }

  const { mengantar } = await getProviderConfig(db, locals);
  if (!mengantar.apiKey) {
    throw new ShippingQuoteError(
      "Layanan ongkir belum dikonfigurasi.",
      "COMMERCE_UNAVAILABLE",
      503,
    );
  }

  const location = await resolveMengantarArea(
    db,
    async () => {
      const client = new MengantarClient(mengantar.apiKey, mengantar.baseUrl);
      return (keyword) => client.searchAddress(keyword);
    },
    { district: input.district, city: input.city, province: input.province },
  );
  const payload: ProviderLocationsPayload | null = location
    ? (JSON.parse(location.body) as ProviderLocationsPayload)
    : null;
  const matches = resolveProviderDestinations(
    payload?.items ?? [],
    input.district,
    input.city,
  ).filter((item) => normalizeProvinceCode(item.province) === code);
  const destinationId = matches[0]?.location_id;
  if (
    !destinationId ||
    matches.some((item) => item.location_id !== destinationId)
  ) {
    throw new ShippingQuoteError(
      "Tujuan belum pasti.",
      "AMBIGUOUS_DESTINATION",
      422,
    );
  }

  const result = await resolveEligibleShippingRates(db, locals, {
    variantKey: String(input.variant_id),
    quantity: input.quantity,
    destinationId,
    paymentMethod: "cod",
    destinationProvince: code,
    noPrimaryFallback: true,
  });

  const store = await db
    .prepare("SELECT cod_fee_bearer FROM stores ORDER BY id LIMIT 1")
    .first<{ cod_fee_bearer: string | null }>();
  if (!store || !result.variant || result.fallbackUsed) {
    throw new ShippingQuoteError(
      "Tarif ongkir belum tersedia.",
      "COMMERCE_UNAVAILABLE",
      503,
    );
  }

  const unitPrice = Number(result.variant.unitPrice);
  const subtotal = unitPrice * input.quantity;
  const warehouseId = result.warehouse?.id ?? null;
  const bearer = normalizePaymentFeeBearer(store.cod_fee_bearer);
  const routeId = await sha256Hex(
    JSON.stringify([destinationId, result.originId, warehouseId]),
  );

  const seenQuoteIds = new Set<string>();
  const rates: OpsQuoteRate[] = [];
  for (const rate of result.rates) {
    if (rate.unsupported || rate.unsupported_cod) continue;
    const courier = String(rate.courier_code ?? "").trim();
    const service = String(rate.courier_service ?? "").trim();
    const estimatedDays = String(rate.estimated_days ?? "").trim();
    const shipping = Number(rate.price);
    if (
      !courier ||
      !service ||
      CONTROL_CHAR_RE.test(courier) ||
      CONTROL_CHAR_RE.test(service) ||
      CONTROL_CHAR_RE.test(estimatedDays)
    ) {
      continue;
    }
    const amount = subtotal + shipping;
    const total = calculateCodCustomerTotal(amount, bearer);
    const buyerCodFee = total - amount;
    if (
      ![unitPrice, subtotal, shipping, buyerCodFee, total].every(
        isSafeNonNegativeInt,
      )
    ) {
      throw new Error("invalid_quote_amount");
    }

    // Comparison fingerprint matching Csai `createAdsBookReader` (`readRate`).
    const quoteId = await sha256Hex(
      JSON.stringify([
        input.variant_id,
        input.quantity,
        input.district,
        input.city,
        input.province,
        input.payment_method,
        routeId,
        courier,
        service,
        unitPrice,
        subtotal,
        shipping,
        buyerCodFee,
        total,
      ]),
    );
    if (seenQuoteIds.has(quoteId)) continue;
    seenQuoteIds.add(quoteId);

    rates.push({
      warehouse_id: warehouseId,
      courier,
      service,
      unit_price: unitPrice,
      subtotal,
      shipping,
      buyer_cod_fee: buyerCodFee,
      total,
      route_id: routeId,
      quote_id: quoteId,
      estimated_days: estimatedDays,
    });
  }

  if (!rates.length) {
    throw new ShippingQuoteError(
      "Kurir COD tidak tersedia.",
      "NO_COD_RATE",
      422,
    );
  }
  return { destinationId, rates };
}

export function opsCommerceRoute(
  operation: "commerceCatalog" | "commerceQuote",
): APIRoute {
  return async ({ request, url, locals }) => {
    const access = await validateOpsRequest(request, locals, operation);
    if (!access.allowed) return access.response;

    const finish = (response: Response) => {
      for (const [name, value] of Object.entries(access.headers)) {
        response.headers.set(name, value);
      }
      return access.finalize(response);
    };

    const db = access.key.database;
    try {
      if (operation === "commerceCatalog") {
        const result = await lookupOpsCatalogBySku(db, url.searchParams.get("sku"));
        if (!result.ok) {
          return finish(opsError(result.message, result.status, result.code));
        }
        return finish(opsJson({ success: true, data: result.item }));
      }

      const body = await request.json().catch(() => null);
      const parsed = opsCommerceQuoteSchema.safeParse(body);
      if (!parsed.success) {
        return finish(invalidInputResponse());
      }
      const { rates } = await quoteOpsCodShipping(db, locals, parsed.data);
      return finish(opsJson({ success: true, data: { rates } }));
    } catch (error) {
      if (error instanceof ShippingQuoteError) {
        return finish(opsError(error.message, error.status, error.code));
      }
      console.error("ops-commerce-failed", {
        operation,
        error: error instanceof Error ? error.message : String(error),
      });
      return finish(
        opsError("Layanan belum tersedia.", 503, "COMMERCE_UNAVAILABLE"),
      );
    }
  };
}
