# cekat.shop

> Verified against disk: 2026-12-25 @ `f41920b` (setup steps run from a clean clone with no Cloudflare or GitHub login)

The live store **cekat.shop**: storefront, landing pages, checkout with COD and online payment, orders, courier
dispatch, ad tracking and admin, in one Cloudflare Worker with its own D1 database. It is an install of
**AdsBookCMS**, whose product repository (`ongkipro/adsbookcms`) is private and is not needed to work here.

- A push to `main` runs CI and **deploys nothing**. `npm run deploy` changes the live store.
- This repository is **public**. Never commit a secret, customer data or another store's figures.

## Set up a new device

Needs Git, **Node 22.23.4 or newer** and npm 10+. On Windows, work inside WSL2, with the clone in the Linux home folder.

```bash
git clone https://github.com/ongkipro/cekat-shop.git && cd cekat-shop
npm ci
npm run check && npm test     # 0 errors, 0 failed
npm run dev:local             # http://localhost:8787, leave it running
npm run dev:seed              # second terminal: dummy products and orders
```

Log in at <http://localhost:8787/hello> as `admin` / `dev-local-password-123`. No `.env`, `.dev.vars`, API key or
Cloudflare login is needed: everything is local and the courier and payment providers are stand-ins.

| To also | You need | Check it |
| --- | --- | --- |
| Push | GitHub `write` on this repository, and your own GitHub login on the device (`gh auth login`) | `gh repo view ongkipro/cekat-shop --json viewerPermission` prints `WRITE` or `ADMIN` |
| Deploy | Access to the **Olando** Cloudflare account, then `npx wrangler login` | `npx wrangler whoami` lists Olando |

Ask the owner for missing access. Never share a login or token through chat or a file in the repository.
Set your own Git name and email first; a GitHub `noreply` address keeps your email out of a public history.

## Daily work

```bash
git switch main && git pull --ff-only
git switch -c fix/short-name
# edit, then:
npm run check && npm test && npm run build
git add <the files you changed> && git commit -m "fix: what changed"
git push -u origin HEAD
gh pr create --fill && gh pr checks --watch      # merge when Verify is green
```

A small, checked change may also go straight to `main`. If a push is rejected, someone else pushed first:
`git pull --rebase`, run the checks again, push. Never force-push. Deploying is a separate step with its own
approval: `RELEASE.md`, "Commit, push, deploy as a collaborator".

## If you are an AI agent

Read `AGENTS.md` before the first edit; §0 is the short version. `CLAUDE.md` and `GEMINI.md` only load it.
Then `STATUS.md` (top entry) for the current state, and `docs/ROUTE-MAP.md` to find the file behind a URL.

---

## Local store in detail

Open <http://localhost:8787>: it redirects to `/install`; the token is
`dev-local-install-token`. Everything a live store does works here with no
account anywhere — D1, KV and R2 are local (`.wrangler/dev-local-state`), and
Mengantar and AutoLaris are answered by `scripts/dev-providers.ts` on port
8788 with deterministic fake rates, waybills and QRIS/VA instructions. So the
whole path runs: install → product → warehouse → checkout (COD, QRIS, VA) →
payment → dispatch.

| Need | Command |
| --- | --- |
| Start over with an empty store | `npm run dev:local -- --reset` |
| Fill a running store with dummy data | `npm run dev:seed` — installs if needed, logs in as `admin` / `dev-local-password-123`, adds a warehouse, four products plus one draft, and a dozen orders placed through the real checkout (COD, QRIS, VA), then settles one payment, dispatches two and cancels one. Run it again for another batch. `--images=<dir>` uses `<dir>/<slug>.webp` as a product's photo — keep that folder outside the repository |
| Skip the build when only data changed | `npm run dev:local -- --no-build` |
| Open it from another device on your Tailscale network | `npm run dev:local -- --ip=$(tailscale ip -4)` (listens on that address only) |
| Pick up a code change | stop it and run `npm run dev:local` again — a `npm run build` underneath a running server swaps `dist/` out from under it and static files answer 404 until restart |
| Run the hourly job now (payment reconciliation, outbox drains, alerts) | `curl 'http://localhost:8787/cdn-cgi/handler/scheduled?cron=7+*+*+*+*'` |
| Mark a QRIS/VA payment paid, then run the hourly job | find the id with `curl http://127.0.0.1:8788/__dev/autolaris/payments`, then `curl -X POST 'http://127.0.0.1:8788/__dev/autolaris/pay?transaction_id=<id>'` |
| Read the local database | `npx wrangler d1 execute OMS_DB --local --persist-to .wrangler/dev-local-state --command "SELECT …"` |

The one thing that is not local: the `AI` binding (Workers AI) always calls
Cloudflare, so the content workbench's AI draft needs `wrangler login` and may
be billed. Nothing else in the store uses it.

`npm run dev` (Astro dev server) is faster for pure UI work and also runs with
local bindings, but without the provider stand-ins and the scheduled handler.

---

## Stack

| Layer | Choice |
| --- | --- |
| Framework | Astro 7, full SSR (`output: 'server'`) |
| Islands | React 19 |
| Runtime | Cloudflare Workers (`nodejs_compat`) |
| Database | Cloudflare D1, accessed with raw prepared statements |
| Sessions / counters | Cloudflare D1 (`admin_sessions`, `rate_limits`); KV holds caches and alert state only (ADR-021) |
| Media | Cloudflare R2 |
| AI | Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) for admin content drafting |
| Styling | Tailwind CSS v4 + shadcn/ui |
| Package manager | npm (`package-lock.json` is authoritative) |

Requires Node 22.23.4+ and npm 10+.

---

## Commands

Every command below exists in `package.json`.

```bash
npm run dev            # astro dev on :4321
npm run cf:dev         # wrangler dev --local

npm test               # node --test over src/lib and src/plugins
npm run route-map      # regenerate docs/ROUTE-MAP.md + route-map.xml from src/pages
npm run check          # astro check && tsc --noEmit
npm run build          # astro build

npm run db:migrate:local     # optional local preflight; runtime also upgrades

npm run docs:check     # local links and headings in every Markdown file

# LIVE: these act on cekat.shop. Ask the owner first.
npm run deploy               # preflight + build + wrangler deploy
npm run db:migrate:remote    # optional; the Worker migrates itself on its first request
```

There is no migration generator. Drizzle was removed entirely (ADR-005) — `db:generate` is not a script and drizzle-kit is not a dependency. Write migrations by hand, forward only; never edit one that has been applied.

A green build is not proof the storefront works. For any browser-visible change, open the page — an unterminated `.astro` frontmatter block once returned 404 on a live route while every static check stayed green.

---

## Deploying

A push runs CI only. The owner-approved `npm run deploy`, from an up-to-date `main`, puts it live; the new Worker
applies missing migrations on its first database-backed request. Procedure and rollback: `RELEASE.md`.

---

## Repository layout

```
src/
  pages/           storefront, admin, /api/*, /api/v1/*, feeds, media
  components/      admin/  storefront/ (forms, home, seo, shared, tracking, templates)  ui/
  lib/             business logic and colocated tests
  db/              hand-authored migrations — the only schema description
  layouts/         BaseLayout, AdminLayout, EmbedLayout
  styles/           foundation.css (shared) + one entry per surface:
                    admin.css, storefront.css, form-hybrid.css (checkout)
  data/             reference data (Indonesian districts) + legal page templates
  middleware.ts     identity resolution, install gate, session, role policy, embed CSP
scripts/            maintenance scripts (route-map, preflight-deploy, safelists)
public/             static assets served by the Cloudflare adapter
docs/ROUTE-MAP.md   generated dictionary: URL → file → libs → tables → tests
docs/route-map.xml  the same, for tools and grep — never edited by hand
```

---

## Configuration

Identity resolves **row first, environment second, product default last**, on every request:

- **D1 `stores` row** — store name, canonical URL, description, tagline, logo, theme colour, locale, storefront template, and the provider half: API keys, tracking IDs, fee policy, payment toggles, CRM templates, support contact. Edited from `/admin`, effective on the next request with no rebuild.
- **Worker runtime env** — secrets and a few public vars, read through `getRuntimeEnv()`. A deploy, no rebuild.
- **Build-time bundle** — the `PUBLIC_SITE_*` vars reach `import.meta.env` from `wrangler.jsonc` `vars` and `.env`, frozen by `astro build`. They are the fallback for a store that has not set a field, which before the wizard runs is every field, so keep them accurate — but they are no longer where a running store's identity lives.

Provider credentials follow a **D1-first, env-fallback** rule, and `provider-config.ts` reports which source won.

---

## Integrating

- **Headless API** — `/api/v1/*`, key-authenticated, documented in `STOREFRONT_INTEGRATION.md`.
- **Embeddable checkout** — `/embed/form`, origin-restricted through a stored allowlist.
- **Ad signals** — Meta Pixel + CAPI with `event_id` deduplication, Google Ads with Enhanced Conversions and Consent Mode v2. `TRACKING_SPECS.md` is the contract.
- **Catalog feeds** — `/feed/google-catalog.xml` and `/feed/meta-catalog.xml`. Each product publishes one item. Its numeric Product ID is also the API `content_id`, Meta `content_ids`, Google ecommerce `item_id`, and feed `<g:id>`, byte for byte (ADR-017).

---

## Documentation

`AGENTS.md` §2 owns the ownership table — which document is authoritative for which subject. It is not repeated here; when both files carried a copy, they drifted.

Every document carries the date and commit it was verified against (ADR-010). **If a document and the code disagree, the code is right and the document is the bug.**

The one document that cannot drift is the one that is not written: `docs/ROUTE-MAP.md` and `docs/route-map.xml` are generated by `npm run route-map` from `src/pages/` and `src/lib/`, and `src/lib/route-map.test.ts` fails the suite the moment the committed map and the filesystem disagree. Start an audit there — every route with its file, HTTP verbs, auth boundary, admitted roles, the `src/lib` modules it imports, the D1 tables that surface touches and the tests that would catch a regression; then the same book from the module side.

---

## Status

Current state is the top entry of `STATUS.md`; open work is `UNIMPLEMENTED_SPECS.md` and `TASKS.md`; history is
`BUILD-LOG.md`. All of them came with the product, so older entries describe other stores.
