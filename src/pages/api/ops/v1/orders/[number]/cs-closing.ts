import type { APIRoute } from "astro";
import { getRuntimeEnv } from "../../../../../../lib/env";
import { opsError, validateOpsRequest } from "../../../../../../lib/ops-api";
import { applyOpsOrderCsClosing } from "../../../../../../lib/ops-cs-closing";

export const prerender = false;

/**
 * PRD A50, REQ-297: idempotent orthogonal CS closing write for external
 * integrations (`ops:orders:write`, `Idempotency-Key` required).
 */
export const PATCH: APIRoute = async ({ request, params, locals }) => {
  const access = await validateOpsRequest(request, locals, "orderCsClosing");
  if (!access.allowed) return access.response;
  const database = getRuntimeEnv(locals)?.OMS_DB as D1Database;
  const body = await request.json().catch(() => null);
  try {
    const outcome = await applyOpsOrderCsClosing({
      database,
      apiKeyId: access.key.id,
      pii: access.key.scopes.includes("ops:orders:read_pii"),
      orderNumber: String(params.number || ""),
      idempotencyKeyHeader: request.headers.get("idempotency-key"),
      body,
      locals,
    });
    if (!outcome.ok) {
      return access.finalize(
        opsError(outcome.message, outcome.status, outcome.code, access.headers),
      );
    }
    return access.finalize(
      new Response(outcome.rawBody, {
        status: outcome.status,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          ...(outcome.replayed ? { "x-idempotency-replayed": "true" } : {}),
          ...access.headers,
        },
      }),
    );
  } catch (error) {
    console.error("ops-order-cs-closing", error);
    return access.finalize(
      opsError("Status closing CS gagal diperbarui.", 500, "INTERNAL", access.headers),
    );
  }
};
