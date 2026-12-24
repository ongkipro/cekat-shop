import { opsCommerceRoute } from "../../../../lib/ops-commerce.ts";

export const prerender = false;

/**
 * PRD A50 / A-466a: read-only authoritative SKU price lookup under `ops:catalog:read`.
 */
export const GET = opsCommerceRoute("commerceCatalog");
