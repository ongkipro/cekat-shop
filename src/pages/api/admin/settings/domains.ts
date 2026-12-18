import type { APIRoute } from "astro";
import { jsonError, jsonOk } from "../../../../lib/api.ts";
import { getRuntimeEnv } from "../../../../lib/env.ts";
import {
  createCustomDomain,
  CustomDomainError,
  deleteCustomDomain,
  listCustomDomains,
  updateCustomDomain,
} from "../../../../lib/custom-domains.ts";

export const prerender = false;

/**
 * Custom domains for Anti-Spy LP isolation (PRD A48, REQ-288, ADR-038).
 * Owner and admin only (`ADMIN_API_ROUTES`).
 */
function requireAdminDatabase(locals: App.Locals): D1Database {
  if (!locals.admin) throw new CustomDomainError("Unauthorized", 401);
  if (locals.admin.role !== "owner" && locals.admin.role !== "admin") {
    throw new CustomDomainError("Hanya owner atau admin yang dapat mengelola custom domain.", 403);
  }
  const db = getRuntimeEnv(locals)?.OMS_DB as D1Database | undefined;
  if (!db?.prepare) throw new CustomDomainError("Database belum tersedia.", 503);
  return db;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    throw new CustomDomainError("Body JSON tidak valid.", 400);
  }
}

async function loadDomainsPayload(db: D1Database) {
  const [domains, lpResult] = await Promise.all([
    listCustomDomains(db),
    db
      .prepare("SELECT id, slug, title, is_active FROM landing_pages WHERE COALESCE(source, 'cms') = 'cms' ORDER BY title ASC")
      .all<{ id: string; slug: string; title: string; is_active: number }>()
      .catch(() => ({ results: [] as Array<{ id: string; slug: string; title: string; is_active: number }> })),
  ]);
  return {
    data: domains,
    landing_pages: (lpResult.results ?? []).map((row) => ({
      id: String(row.id),
      slug: String(row.slug),
      title: String(row.title),
      is_active: Number(row.is_active) === 1,
    })),
  };
}

function failure(error: unknown, fallback: string) {
  if (error instanceof CustomDomainError) return jsonError(error.message, error.status);
  console.error("admin-settings-domains", error);
  return jsonError(fallback, 500);
}

export const GET: APIRoute = async ({ locals }) => {
  try {
    return jsonOk(await loadDomainsPayload(requireAdminDatabase(locals)));
  } catch (error) {
    return failure(error, "Daftar custom domain gagal dimuat.");
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  try {
    const db = requireAdminDatabase(locals);
    const body = await readBody(request);
    await createCustomDomain(db, {
      hostname: body.hostname,
      mode: body.mode,
      root_landing_page_id: body.root_landing_page_id,
      is_active: body.is_active,
    });
    return jsonOk(await loadDomainsPayload(db), 201);
  } catch (error) {
    return failure(error, "Custom domain gagal ditambahkan.");
  }
};

export const PATCH: APIRoute = async ({ request, locals }) => {
  try {
    const db = requireAdminDatabase(locals);
    const body = await readBody(request);
    await updateCustomDomain(db, Number(body.id), {
      hostname: body.hostname,
      mode: body.mode,
      root_landing_page_id: body.root_landing_page_id,
      is_active: body.is_active === undefined ? undefined : body.is_active === true,
    });
    return jsonOk(await loadDomainsPayload(db));
  } catch (error) {
    return failure(error, "Custom domain gagal diperbarui.");
  }
};

export const DELETE: APIRoute = async ({ request, locals }) => {
  try {
    const db = requireAdminDatabase(locals);
    const body = await readBody(request);
    await deleteCustomDomain(db, Number(body.id));
    return jsonOk(await loadDomainsPayload(db));
  } catch (error) {
    return failure(error, "Custom domain gagal dihapus.");
  }
};
