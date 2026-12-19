import type { APIRoute } from "astro";
import { jsonError, jsonOk } from "../../../../lib/api.ts";
import { getRuntimeEnv } from "../../../../lib/env.ts";
import { pluginContext, savePluginSettings } from "../../../../plugins/registry.ts";
import {
  CSAI_ABANDONED_GRACE_MAX,
  CSAI_ABANDONED_GRACE_MIN,
  csaiWebhookStatus,
  drainPendingCsaiDeliveries,
  getCsaiWebhookConfig,
  normalizeAbandonedGraceMinutes,
  testCsaiWebhookConnection,
} from "../../../../plugins/csai-webhooks/sync.ts";
import { validateWebhookEndpointUrl } from "../../../../plugins/csai-webhooks/sign.ts";

export const prerender = false;

type Payload = {
  action?: "save" | "test" | "retry";
  webhook_url?: string | null;
  webhook_secret?: string;
  abandoned_grace_minutes?: number;
};

function isOwnerOrAdmin(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}

async function activeContext(locals: App.Locals) {
  const db = getRuntimeEnv(locals)?.OMS_DB;
  if (!db || typeof db !== "object") return null;
  return pluginContext(db as D1Database, getRuntimeEnv(locals), "csai-webhooks");
}

/**
 * Admin-only configuration endpoint for the `csai-webhooks` plugin (PRD A50, REQ-295).
 * Accessible strictly to `owner` and `admin` — never via API keys.
 * Signing secret is strictly write-only and never returned in responses.
 */
export const GET: APIRoute = async ({ locals }) => {
  if (!locals.admin) return jsonError("Sesi admin tidak valid.", 401);
  if (!isOwnerOrAdmin(locals.admin.role)) {
    return jsonError("Hanya Owner atau Admin yang dapat mengakses pengaturan Csai Webhooks.", 403);
  }
  const context = await activeContext(locals);
  if (!context) return jsonError("Plugin Csai Outbound Webhooks belum aktif.", 409);
  return jsonOk(
    {
      data: {
        csai_webhooks: await csaiWebhookStatus(context.database, context.settings),
      },
    },
    200,
    { "cache-control": "no-store" },
  );
};

export const PUT: APIRoute = async ({ request, locals }) => {
  if (!locals.admin) return jsonError("Sesi admin tidak valid.", 401);
  if (!isOwnerOrAdmin(locals.admin.role)) {
    return jsonError("Hanya Owner atau Admin yang dapat mengubah pengaturan Csai Webhooks.", 403);
  }
  const context = await activeContext(locals);
  if (!context) return jsonError("Plugin Csai Outbound Webhooks belum aktif.", 409);

  const body = (await request.json().catch(() => null)) as Payload | null;
  if (!body || typeof body !== "object") return jsonError("Payload tidak valid.", 400);

  if (body.action === "test") {
    const config = getCsaiWebhookConfig(context.settings);
    if (!config) return jsonError("Endpoint dan signing secret webhook belum dikonfigurasi.", 400);
    const result = await testCsaiWebhookConnection(config);
    return result.ok
      ? jsonOk({ verified: true, message: result.message }, 200, { "cache-control": "no-store" })
      : jsonError(result.message, 502, { verified: false });
  }

  if (body.action === "retry") {
    const config = getCsaiWebhookConfig(context.settings);
    if (!config) return jsonError("Endpoint dan signing secret webhook belum dikonfigurasi.", 400);
    const delivered = await drainPendingCsaiDeliveries(context.database, config);
    const status = await csaiWebhookStatus(context.database, context.settings);
    return jsonOk(
      {
        message: `${delivered} event tertunda berhasil dikirim ulang.`,
        data: { csai_webhooks: status },
      },
      200,
      { "cache-control": "no-store" },
    );
  }

  if (body.action !== "save") return jsonError("Aksi tidak valid.", 400);

  if (body.webhook_url === null) {
    await savePluginSettings(context.database, "csai-webhooks", {});
    context.settings = {};
    return jsonOk(
      {
        message: "Konfigurasi endpoint Csai Webhooks dihapus.",
        data: { csai_webhooks: await csaiWebhookStatus(context.database, context.settings) },
      },
      200,
      { "cache-control": "no-store" },
    );
  }

  const storedUrl =
    typeof context.settings.webhook_url === "string" ? context.settings.webhook_url : "";
  const candidateUrl =
    typeof body.webhook_url === "string" && body.webhook_url.trim()
      ? body.webhook_url.trim()
      : storedUrl;
  const urlCheck = validateWebhookEndpointUrl(candidateUrl);
  if (!urlCheck.ok) {
    return jsonError(urlCheck.error, 400);
  }

  const storedSecret =
    typeof context.settings.webhook_secret === "string" ? context.settings.webhook_secret : "";
  const nextSecret =
    (typeof body.webhook_secret === "string" ? body.webhook_secret.trim().slice(0, 256) : "") ||
    storedSecret.trim();
  if (nextSecret.length < 16) {
    return jsonError("Signing secret wajib minimal 16 karakter.", 400);
  }

  const rawGrace =
    body.abandoned_grace_minutes === undefined
      ? normalizeAbandonedGraceMinutes(context.settings.abandoned_grace_minutes)
      : Number(body.abandoned_grace_minutes);
  if (
    !Number.isInteger(rawGrace) ||
    rawGrace < CSAI_ABANDONED_GRACE_MIN ||
    rawGrace > CSAI_ABANDONED_GRACE_MAX
  ) {
    return jsonError(
      `Grace period abandoned lead harus ${CSAI_ABANDONED_GRACE_MIN} sampai ${CSAI_ABANDONED_GRACE_MAX} menit.`,
      422,
    );
  }

  context.settings = {
    webhook_url: urlCheck.url,
    webhook_secret: nextSecret,
    abandoned_grace_minutes: rawGrace,
  };
  await savePluginSettings(context.database, "csai-webhooks", context.settings);

  return jsonOk(
    {
      message: "Pengaturan Csai Outbound Webhooks berhasil disimpan.",
      data: { csai_webhooks: await csaiWebhookStatus(context.database, context.settings) },
    },
    200,
    { "cache-control": "no-store" },
  );
};
