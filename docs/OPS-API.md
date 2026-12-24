# AdsBookCMS — Operations API contract

> Verified against disk: 2026-11-02 @ `b4db64e` + feat/developer-guide working tree

The operations API lets a store's own tooling — a script, a spreadsheet sync,
the `adsbook` CLI, an agent — read the store's orders. It is the server-to-server
twin of the storefront headless API in
[STOREFRONT_INTEGRATION.md](../STOREFRONT_INTEGRATION.md): same keys, same rate
limits, same audit trail, different scopes and a different base path.

This document owns the contract's rules. The machine-readable shape (every
parameter and field) is the OpenAPI 3.1 document the install serves at
`GET /api/ops/v1/openapi.json`, generated from `src/lib/ops-openapi.ts`.
`src/lib/ops-openapi.test.ts` fails when that document and the operations table
in `src/lib/ops-api.ts` disagree, or when the order serializer writes a field the
schema does not name. Requirements: PRD A45, REQ-251 to REQ-264.

Operators read the same rules in Indonesian in the admin Docs book
(`/admin/docs`, owner and admin). Its endpoint, scope, limit and CLI tables are
rendered from `OPS_OPERATIONS`, `HEADLESS_OPERATIONS`, the scope lists and the
CLI's own usage text; its prose is owned by this document and
STOREFRONT_INTEGRATION.md, so a rule changed here is changed there too
(`src/components/admin/docs/DocsChapter.astro`).

## 1. Calling it

- Base path: `https://<store-domain>/api/ops/v1`.
- Auth: `Authorization: Bearer <key>` (or `X-App-Key: <key>`). Keys are
  issued in admin › Pengaturan › Headless API
  (`/admin/settings/developer`).
- **No CORS.** Responses carry no `Access-Control-*` header and the storefront
  origin allowlist is not consulted, so a browser on another origin can never
  read one. Call it from a server or a terminal; never put an ops key in
  browser code.
- Every response is `Cache-Control: no-store`: order payloads carry buyer data.
- Rate limit and daily quota are per key (defaults 120/min, 10,000/day) and
  reported in `X-RateLimit-*` and `X-DailyQuota-*` headers.

## 2. Scopes

| Scope | Grants | Status |
| --- | --- | --- |
| `ops:orders:read` | Order list, order detail, this contract | Live |
| `ops:orders:read_pii` | Adds buyer name, phone, email, street address, postal code, `cs.assigned_whatsapp_phone`, ad click-id values, VA number and who switched a payment | Live |
| `ops:orders:write` | Idempotent orthogonal CS closing state writes (`PATCH /orders/{number}/cs-closing`, REQ-297) | Live |
| `ops:shipping:write` | Shipping actions | Reserved (v2) |
| `ops:reports:read` | Reports | Reserved (REQ-258) |
| `ops:catalog:read` | Authoritative active SKU lookup (`GET /catalog`) and read-only COD shipping quotes (`POST /quote`, A-466a) | Live |

- No `ops:` scope is ever a default. A key is created or changed only with an
  explicit scope list.
- Only the `owner` role issues, changes or revokes a key holding an `ops:`
  scope.
- A storefront scope never satisfies an operations route, and an `ops:` scope
  never satisfies a storefront route. A key may hold both sets.
- `ops:orders:read_pii` is additive: without it the same routes answer with the
  buyer fields omitted, not refused.

## 3. Operations

| Method | Path | Scope |
| --- | --- | --- |
| `GET` | `/orders` | `ops:orders:read` |
| `GET` | `/orders/{number}` | `ops:orders:read` |
| `PATCH` | `/orders/{number}/cs-closing` | `ops:orders:write` |
| `GET` | `/catalog` | `ops:catalog:read` |
| `POST` | `/quote` | `ops:catalog:read` |
| `GET` | `/openapi.json` | `ops:orders:read` |

### Listing orders

Two modes, chosen by `updated_since`:

- **Browse** (no `updated_since`): newest first by creation time.
- **Sync** (`updated_since=<ISO-8601>`): oldest change first by `updated_at`.
  Store the last `updated_at` you received and ask again from it. Every write
  to an order advances `updated_at` (a database trigger, migration `0075`), so
  status changes, payment switches, resi updates and admin edits all surface.

Pages hold up to 100 orders (default 50). `next_cursor` is opaque, bound to
the mode it was issued in, and `null` on the last page. Filters: `kind`
(`order`, `lead` = abandoned checkout, `all`), `status`, `payment_method`,
`payment_status`, `cs_closing_status` (`open`, `closed`, `lost`, `void`),
`date_filter` (+ `date_start`/`date_end` for `custom`, the
admin's Jakarta-day rule), `source_slug`, `utm_campaign`.

### Order fields

Amounts are whole rupiah. `void: true` marks an order released from the books.
The `cs` block carries derived `closing_status` (`open | closed | lost | void`),
`raw_closing_status`, `closed_at`, `assigned_cs_name`, and `assignment_overflow`,
adding `assigned_whatsapp_phone` only when the key holds `ops:orders:read_pii`.
Attribution carries `source_slug`, `source_host`, the resolved `traffic_source`
and the five UTM tags as captured; it never carries click-id values without
`ops:orders:read_pii`. The detail adds `items` (with the weight recorded at
order time) and the latest payment instruction.

### Updating CS closing state (`PATCH /orders/{number}/cs-closing`)

Requires `ops:orders:write` and header `Idempotency-Key` (1–128 printable ASCII
chars, retained 48h per `(api_key_id, operation, idempotency_key)`). Body takes
`cs_closing_status` (`open | closed | lost`) and optional
`expected_previous_status` (`open | closed | lost | void`). Replays with the
same key and body return cached `200` (`X-Idempotency-Replayed: true`) without
writing twice; reusing a key with a different payload returns `409
IDEMPOTENCY_KEY_CONFLICT`. Void, cancelled, returned, or abandoned orders
return `409 ORDER_VOID`; stale `expected_previous_status` returns `409
STATUS_CONFLICT`. Only `cs_closing_status`, `cs_closed_at`, and `updated_at`
change (never payment, shipping, dispatch, or Meta CAPI). Outbound webhook
events carry `changed_by: "integration"`.

### Authoritative catalog lookup & COD shipping quotes (A-466a, read-only)

Requires `ops:catalog:read`. Never accepts caller amounts, never creates orders,
and never books shipments (`POST /chat-orders` remains deferred to A-466b until
Phase 3 cutover gates in Csai `ADR-0001` §5 pass).

- **`GET /catalog?sku=<exact_sku>`** — Resolves exactly one active product
  variant (`products.is_active = 1`) and returns `variant_id`, `sku`, `product`,
  `variant`, `unit_price`, nullable `compare_price`, and nullable `weight_grams`
  in whole IDR. Inactive, missing, or duplicate SKUs return `422 SKU_UNRESOLVED`.
- **`POST /quote`** — Strict JSON body (`variant_id`, `quantity` `1..100`, exact
  `district`, `city`, `province`, and `payment_method: "cod"`). Rejects unknown
  regions (`422 REGION_REQUIRED`), COD-disabled provinces (`422 COD_UNAVAILABLE`),
  ambiguous destinations (`422 AMBIGUOUS_DESTINATION`), inactive variants (`404
  VARIANT_NOT_FOUND`), or missing COD couriers (`422 NO_COD_RATE`). Returns
  `data.rates[]` with `warehouse_id`, `courier`, `service`, `unit_price`,
  `subtotal`, `shipping`, `buyer_cod_fee`, `total` (IDR), `estimated_days`, and
  deterministic SHA-256 `route_id` + `quote_id` comparison fingerprints.

## 4. Errors

```json
{ "success": false, "error": { "message": "…", "code": "FILTER_INVALID" } }
```

| Status | Meaning |
| --- | --- |
| 400 | Invalid filter, limit, cursor, missing/invalid `Idempotency-Key`, or invalid `PATCH` JSON body |
| 401 | Key missing, invalid or revoked |
| 403 | Key lacks the operation's scope (`API_SCOPE_FORBIDDEN`) |
| 404 | No order has this number |
| 409 | Idempotency key payload conflict (`IDEMPOTENCY_KEY_CONFLICT`), void/cancelled order (`ORDER_VOID`), or stale `expected_previous_status` (`STATUS_CONFLICT`) |
| 422 | Invalid custom date range, invalid catalog/quote input, unresolved SKU, invalid region, COD-excluded province, ambiguous destination, or no COD rate |
| 429 | Rate limit or daily quota exhausted |
| 503 | Key store or usage policy unavailable |

Every call made with a recognised key, allowed or refused, is written to the
key's audit trail as `ops.<operation>`.

## 5. The `adsbook` CLI

A client of this API only, in `scripts/adsbook.ts` (logic in
`src/lib/adsbook-cli.ts`), no dependency beyond Node. Run it from a checkout
with `npm run -s adsbook -- <command>`; `-s` keeps npm's banner out of stdout
so `--json` output pipes cleanly.

```bash
npm run -s adsbook -- login --url https://toko.example   # asks for the key, hidden
npm run -s adsbook -- orders list --status pending
npm run -s adsbook -- orders list --updated-since 2026-10-30T00:00:00Z --json
npm run -s adsbook -- orders show INV-10023
npm run -s adsbook -- logout
```

- `login` checks the key against `/openapi.json` before storing it, so a key
  without `ops:orders:read` is refused, not saved. It reads the key from
  stdin when piped, otherwise prompts without echo; `--key` exists for
  scripts but leaves the key in shell history.
- Credentials live in `~/.config/adsbook/credentials.json`, mode 0600 (the
  directory 0700). `logout` deletes the file. The key never appears in the
  CLI's output or errors.
- `--json` prints exactly the API's `data`; for a list, the next page's
  cursor goes to stderr. Human output shows times in WIB.
- Every `orders list` filter in §3 is a flag: `--status`, `--payment-method`,
  `--date-filter`, `--updated-since`, `--cursor`, and so on.
- Store URLs must be `https://`, except `http://localhost`.

## 6. Changing the contract

Add the route under `src/pages/api/ops/v1`, register it in `OPS_OPERATIONS`
with one minimum scope, describe it in `src/lib/ops-openapi.ts`, and update
§3 here (and §5 when the CLI gains a command). The tests refuse a route
missing from the table and a table entry missing from the document. A
breaking change to a field or parameter needs a new version path, not an
edit to `v1`.
