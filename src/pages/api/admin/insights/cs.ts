import type { APIRoute } from 'astro';
import { jsonError, jsonOk } from '../../../../lib/api.ts';
import { parseCsSlaConfigPatch, updateStoreCsSlaConfig } from '../../../../lib/cs-sla.ts';
import { getRuntimeEnv } from '../../../../lib/env.ts';
import { answerInsights, csPerformanceReport } from '../../../../lib/insights.ts';

export const prerender = false;

function isLeaderOrOwner(role: string | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Per-CS AdsForm-style performance, response & closing SLA compliance,
 * live breach queue, daily trend, and WIB daily quota usage (Owner & Admin/Leader only).
 */
export const GET: APIRoute = ({ locals, url }) => {
  if (!locals.admin) {
    return jsonError('Sesi admin tidak valid.', 401);
  }
  if (!isLeaderOrOwner(locals.admin.role)) {
    return jsonError('Hanya Owner atau Admin/Leader yang dapat mengakses Analitik CS.', 403);
  }
  return answerInsights({ locals, url }, 'admin-insights-cs', (database, period, filter) =>
    csPerformanceReport(database, period, filter),
  );
};

/** Update store-wide CS SLA target settings (First Response, Closing, WIB working hours). */
export const PATCH: APIRoute = async ({ locals, request }) => {
  if (!locals.admin) {
    return jsonError('Sesi admin tidak valid.', 401);
  }
  if (!isLeaderOrOwner(locals.admin.role)) {
    return jsonError('Hanya Owner atau Admin/Leader yang dapat mengubah target SLA CS.', 403);
  }
  const database = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!database || typeof database.prepare !== 'function') {
    return jsonError('Database analitik belum tersedia.', 503);
  }
  const body = await request.json().catch(() => null);
  const parsed = parseCsSlaConfigPatch(body);
  if (!parsed.ok) {
    return jsonError(parsed.error, 422);
  }
  try {
    const saved = await updateStoreCsSlaConfig(database, parsed.config);
    return jsonOk(
      {
        message: 'Target SLA CS berhasil diperbarui.',
        data: { sla_config: saved },
      },
      200,
      { 'cache-control': 'no-store' },
    );
  } catch (error) {
    console.error('admin-insights-cs-patch', error);
    return jsonError('Gagal menyimpan target SLA CS.', 500);
  }
};
