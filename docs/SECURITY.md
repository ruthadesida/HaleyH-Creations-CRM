# Security

_Last updated: 2026-11-03_

## What we protect

Customer contact details and measurements, order values, payment records, staff permissions, and the separation between businesses (the product will be sold to many businesses).

## Threats and controls

| Threat | Control | Tested by |
|---|---|---|
| One business reads or edits another's data (by URL, id or direct API/database request) | RLS on every table, composite foreign keys, security-invoker views, RPCs check roles | `supabase/tests/database/01_isolation.test.sql`; e2e direct-URL tests (once Supabase is connected) |
| Staff exceed their role (e.g. production sees prices, sales issues refunds) | Role helpers in policies and triggers; column-level grants | `02_roles.test.sql` |
| Ex-staff keep access | Deactivated memberships fail every check | `01_isolation.test.sql` |
| Platform admin browses customer records | Admin role has no policies on business data | `01_isolation.test.sql` |
| History tampering | No DELETE grants; append-only audit log; payments voided not edited | `02_roles.test.sql`, `03_money_and_workflow.test.sql` |
| Wrong balances | Derived in SQL; refunds capped; payment rules in triggers | `03_money_and_workflow.test.sql`, `src/lib/money.test.ts` |
| Double-submitted orders / duplicate conversion | Idempotency key; unique `enquiry_id` | `03_money_and_workflow.test.sql` |
| XSS, clickjacking, sniffing | React escaping, CSP, `frame-ancestors 'none'`, X-Frame-Options, nosniff, COOP | `e2e/security.spec.ts` |
| Leaking config or secrets over HTTP | Nothing sensitive in `public/`; raw path-traversal probes | `e2e/security.spec.ts` |
| Secrets committed to git | `.gitignore`, gitleaks in CI | CI `security` job |
| Vulnerable dependencies | `npm audit --omit=dev --audit-level=high`, Dependabot, dependency review, CodeQL | CI |
| Forged invite links | Random 192-bit tokens, only hashes stored, email must match, expiry, revocation | Planned e2e |
| Tampering with the books | Journals only through owner-checked database functions; a constraint trigger refuses unbalanced journals; triggers refuse edits and deletes of posted journals (corrections are reversals); closed years and the month-close date refuse postings; RLS limits the books to owners | `19_books.test.sql` |
| Bots creating accounts, guessing passwords or flooding reset emails | Cloudflare Turnstile on sign-in, sign-up and password reset; Supabase verifies the token once CAPTCHA protection is on (Attack Protection). Joining by invite has no check: the invite link is the proof, and the session starts from a server-made one-time link (`generateLink` + `verifyOtp`), not a password sign-in | `src/lib/captcha.test.ts`; live check by the owner (`docs/DEPLOY.md`) |
| Card data exposure | Never collected or stored (manual payment records only) | Design rule |

## Business logos (2026-11-18)

Private `branding` bucket, folder per business: owners upload and remove, members read (RLS on `storage.objects`). PNG, JPEG and WebP only, checked by the bucket and by the file's own bytes in `uploadLogo`; no SVG (it can carry script). `businesses.logo_path` must point into the business's own folder (check constraint). `/w/[slug]/logo` serves it through the viewer's session with `nosniff` and a sandboxing CSP. The invoice payment details and TIN are readable by every member of the business, production included: they are printed for customers, so they are not treated as payment records.

## Order photos and stock lists (2026-12-10)

- Order photos are private files under `<business>/<order>/`; storage policies check the business and that the order belongs to it; a photo row can only point into its own order's folder; photos are served through `/w/[slug]/order-photos/[id]` with `sandbox` CSP and `nosniff`, never as public URLs. Removing a photo archives it; a trigger stamps who and when, and an archived photo can't be restored by editing the row. Photos, measurements, products and sizes are written to `audit_log`.
- Production sees photos and measurements only for orders it has a job for, through RLS (`app.production_sees_order`), and never the order's customer, contact details or prices.
- Opening stock lists: anyone on the staff may count anything (owner decision for cover when someone is off). Control is the owner's approval of every list plus the audit trail (who entered, who approved). The database refuses the same item and place, or the same new material, on two open lists, so the same stock can't be counted twice by two people. Costs typed by staff are stored but only shown to people allowed to see costs. Tested in `31_opening_entry` and `32_order_photos_measurements`.

## Staff access (2026-12-10)

- `update_member` refuses changes to your own role and deactivating yourself; `accept_invitation` never lowers an active owner (migration 0045, `02_roles`). A business always keeps at least one active owner.

## Known gaps / to do

- CSP still allows `'unsafe-inline'` scripts. Move authenticated routes to nonce-based CSP via `proxy.ts` once auth is built, and add the Supabase origin to `connect-src`.
- HSTS `includeSubDomains; preload` deliberately off until the production domain is final.
- Rate limiting on auth and invite acceptance relies on Supabase Auth limits plus the Turnstile check (2026-11-24).
- CSP allows `https://challenges.cloudflare.com` in `script-src` and `frame-src` for Turnstile.
- Supabase MCP should be scoped to the dev project (`?project_ref=`) once it exists.

## Secret key use (2026-11-05)

The Supabase secret key is used server-side in exactly one place: joining by invite link (`src/app/invite/[token]/actions.ts` via `src/lib/supabase/admin.ts`, `server-only`). It looks the invitation up by the SHA-256 of the link's token, refuses expired, revoked or used invitations, and creates the account only for the invitation's email (never one the visitor types), already confirmed. Then it signs in as that user and accepts through the normal `accept_invitation` RPC, so membership rules stay in the database. Anyone holding the link can join as the invited person, which is why links are single-use, expire in 7 days, can be cancelled, and should only be sent to that person.
