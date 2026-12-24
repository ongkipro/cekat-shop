import { opsCommerceRoute } from "../../../../lib/ops-commerce.ts";

export const prerender = false;

/**
 * PRD A50 / A-466a: read-only authoritative COD shipping quote under `ops:catalog:read`.
 */
export const POST = opsCommerceRoute("commerceQuote");
