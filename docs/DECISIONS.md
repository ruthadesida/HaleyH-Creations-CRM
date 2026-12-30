# Decisions log

Newest first. Each entry: what was decided, and why.

## 2026-12-10

- **Every made-to-order item goes to production, catalogue product or not.** Most made-to-measure pieces are typed in, not picked from the catalogue. Each gets a one-off finished-goods record tied to its order line, so QC, costing, reservation and dispatch follow the same ledger path as catalogue products instead of a separate untracked one. Why: the order HC-00002 never reached the production manager.

## 2026-11-13

- **The app keeps the books.** Owner decision: full bookkeeping from source documents to annual accounts, under IFRS for SMEs, replacing "don't build a replacement accounting system". Why: the business wants one system; the app already holds every sale, payment, purchase and stock movement, so the books can be posted automatically instead of re-keyed into Zoho.
- **Revenue at dispatch, deposits before.** Payments before dispatch are customer deposits (a liability), so revenue follows delivery (IFRS for SMEs Section 23), matching how the app already records cost of goods sold at dispatch.
- **No built-in tax tables.** VAT, PAYE and pension amounts or rates come from the owner; the app tracks and summarises, and never files. Why: rates change and depend on the business's registration; a wrong assumed rate is worse than none.
- **Annual accounts are labelled "Not audited"** until an accountant signs them off in the app.

## 2026-11-08

- **No `window.confirm`.** Confirmations use the app's own dialog (`useConfirm`). Embedded and in-app browsers (WhatsApp, Instagram, preview panes) can block native dialogs and return "no" instantly, so destructive actions silently did nothing. Staff often open links from WhatsApp, so this matters.

## 2026-11-04 (Phase 4)

- **Reports are database functions that re-check the role**; the screen and the CSV export share them, so an export can never show more than the screen. Columns a role can't see come back empty and are dropped. Definitions live in `src/lib/reports.ts` and are written into every CSV.
- **Notifications are computed, not stored**: they're derived from the records on each view, so they can't go stale or be missed by a failed job. No push or email notifications yet.
- **Search runs in one role-aware database function**; production staff never see customers or orders.
- **Message templates only prepare WhatsApp messages**; staff check and send them. No WhatsApp API.
- **CSV imports** (customers, products) are previewed first and idempotent by external ID (or SKU); a customer with the same phone or email is never duplicated. Historical orders and payments are not imported (would double-count stock and cash).
- **Backups**: nightly encrypted (AES-256) GitHub workflow, inactive until secrets are set; the repo is public, so nothing unencrypted is ever uploaded. Restore is proven on every CI run.
- **Live integrations stay "Not connected"** until configured and tested, per the honesty rules.

## 2026-11-04 (Phase 3)

- **Quotation = an order with `confirmed_at` null.** Not a sale; reserves nothing; excluded from order value. Existing (Spec 1) orders were backfilled as confirmed, and those already marked dispatched by hand had their dispatched quantities filled in.
- **Confirm reserves, then plans production**: ready-made lines reserve what is available; the shortfall and made-to-order lines get one linked job per line (`production_jobs.order_item_id`). Custom lines without a catalogue product aren't stock-tracked.
- **Order stage is derived** (`app.refresh_order_stage`): confirmed → in production → ready for dispatch → dispatched; delivered is confirmed by staff. Stage/status columns are no longer directly updatable; the derived-stage path is recognised by the function's own identity (`current_user`), not a session setting.
- **Confirmed orders are fixed** (items, discount, delivery fee). To change one: cancel and re-create (an edit-with-impact screen is later work).
- **Dispatch before full payment** needs an owner's recorded approval (reason kept on the order).
- **Fulfilled sales are recognised at dispatch**; estimated gross profit (owners) = fulfilled sales (after the order discount) − COGS from dispatch and return movements; labelled estimated, flagged incomplete when any unit had no cost; never called net profit.
- **Customer returns go to Quarantine at the order's dispatch cost**; inspection restocks (transfer) or scraps (write-off). Refunds are money only.
- **Cancelling** releases reservations; unstarted jobs are cancelled; started jobs are unlinked and finish for stock. Orders with anything dispatched can't be cancelled.

## 2026-11-04 (Phase 2)

- **Purchasing:** a draft PO is the purchase request; an owner prices and approves it. Prices are cost data (hidden column, `purchase_order_prices()`), so a production manager without cost permission can raise requests and receive goods but never sees prices. Quick purchases set prices and need cost permission.
- **Landed cost** is entered once per receipt and shared by accepted line value; never editable afterwards (reverse and re-receive).
- **Supplier returns reopen the returned quantity on the PO** (a replacement is expected). Close the order if it isn't.
- **WIP lives on the job**, not as a stock location: issue documents carry the value out of stock; completion documents carry it into finished goods at (WIP remaining ÷ units remaining). Rejected units go to Quarantine at the same cost; rework stays in WIP.
- **External makers:** sending material is a transfer to an auto-created "With [maker]" location; it stays reserved for the job until issued.
- **Reservations are per item, not per location**, and the engine refuses any posting that would leave available stock (outside Quarantine) below what's reserved. Material held by one maker counts as available to another job; issuing still needs it at the chosen location.
- **Zero-cost completion** (no materials, labour or costs recorded) flags the item "cost missing" instead of valuing it at ₦0.
- **Maker pay** (approved fee, payments) is owner-only, even for production managers who may see costs.
- **Production documents are corrected from the job**, never reversed from Movements; returns to a finished job are refused.
- Supabase generated types mark nullable RPC arguments as required; `src/lib/rpc.ts` `orNull()` sends a real null.

## 2026-11-04 (later)

- **Signed-in browser tests run only against CI's throwaway local Supabase.** The test helper refuses any non-localhost URL; test users get random passwords and are created pre-confirmed through the admin API.
- **Session check calls `io()` first** (`src/lib/dal.ts`). Supabase's `getClaims()` compares token expiry with the clock; with Partial Prefetching that was reported as `Date.now()` during prerender on every signed-in page. `io()` keeps it at request time. Trade-off (reviewer): the workspace shell is no longer part of the prefetched App Shell, so links into a workspace show the loading skeleton briefly. The docs' alternative (`"use cache: private"`) caches session-derived data in the browser; we chose request-time auth for now and can revisit if navigation feels slow.
- **Root `not-found.tsx`.** The workspace layout 404s non-members, which skips the segment's own not-found page; without a root one, outsiders saw Next's unstyled 404.
- **Bottom tab bar is solid, not translucent**, so labels keep contrast over any content. **The floating New button is hidden on form screens**, where it covered fields.

## 2026-11-04

- **Spec 2 roles:** enum values renamed (`manager` → `front_office`, `production` → `production_manager`), `sales` retired by constraint; owner titles and an owner-granted `can_view_costs`. Refunds and voids became owner-only; the front office can cancel orders.
- **Single inventory ledger** (`stock_documents` + `stock_movements`) written only by SECURITY DEFINER posting functions; costs hidden by column grants and exposed only through permission-checked functions.
- **Moving weighted average per item** (not per location); only a net increase within a document moves it.
- **Lock order:** business row first, then items (ordered by id) on every posting path; idempotency checked under that lock; a reused key for a different action is refused.
- **Counts** post counted − expected (expected recorded at count time). **Opening stock**: one live opening per item and location; posted under the business lock from fresh validation; blank cost = unknown, flagged `cost_missing`.
- **Makers are a directory without logins** for now; restricted maker logins are optional later.
- **Production manager can read products** (needed for BOMs); costs remain hidden unless permitted.

## 2026-11-04 (backlog)

- **Business time zone, reports first.** Reports, the owner overview and notifications now turn timestamps into days with the business's own time zone (`app.business_tz`). The ~20 stock-posting functions that refuse future dates still use Lagos: changing them all is riskier than the gain while every business is in Nigeria. Revisit before onboarding a business far from Lagos.
- **Production inspects returns without customer details.** `returns_to_inspect` returns only the item, quantity, reason and condition, so the production manager can restock or scrap without seeing who returned it or what they paid.
- **Exchanges link one way, once.** An exchange points at one replacement order for the same customer; it can't be re-pointed, so the history stays clear.

## 2026-11-04 (Phase 4 review)

- **The restore test uses the real backup format.** The first version dumped with `pg_dump -n public -t auth.users`; pg_dump ignores `-n` when `-t` is given, so it only backed up logins and proved nothing. CI now runs the same `supabase db dump --data-only` as the nightly backup and restores with the runbook's command, and fails if the dump lacks business data or logins.
- **Gross profit by period, not by order lifetime.** An order dispatched across two months shows each month's share, so the report agrees with Sales by product and the owner overview.
- **Report totals are opt-in per column.** Money columns total by default; quantities only where every row shares a unit; unit costs and percentages never.
- **Imports: one call, 2 MB cap.** Chunking would break the in-file duplicate checks, so a file is sent whole (Server Action limit raised to 4 MB) and larger files must be split.

## 2026-11-03 (later)

- **Spec 2 adopted** (integrated CRM + purchasing + inventory + production). Phases and design decisions in GAP-ANALYSIS.md. Orders/payments/tasks UI folded into Spec 2 phases instead of being built twice.
- **Feature switchboard** (`src/lib/features.ts`) hides every link to an unbuilt area, per "don't produce screens that imply unbuilt functionality".
- **Using the existing Supabase project** "HaleyH Creations CRM" for development now (owner's choice); a clean production project comes before real data.
- **Email confirmation stays on.** Custom email templates need a custom SMTP provider on the free plan; the app's messages account for links opened in another browser.
- **CI browser tests use a throwaway local Supabase**, never the real project.

## 2026-11-03

- **Supabase for database, auth and storage.** Postgres Row Level Security enforces business separation in the database itself, which the owner required. A free plan covers testing.
- **Multi-business schema from day one** with `business_id` on every row and composite foreign keys, so selling to other businesses later needs no data migration.
- **Money in integer kobo, balances derived in SQL.** Avoids rounding errors; staff never type a balance.
- **Separate `status` (open/cancelled) and `fulfilment_stage`.** Payment status is derived. The owner asked for separate payment and fulfilment fields.
- **Archive, never delete; payments voided with a reason.** Keeps audit history intact.
- **Fulfilment stages are a fixed set with per-business labels**, so logic (skip production for ready-made items, dispatch stamps) stays reliable while businesses can rename stages.
- **Staff invites are shareable links** (copy or share via WhatsApp), not emails, because Supabase's built-in email is rate-limited and production email needs a paid SMTP provider.
- **Production staff get a dedicated RPC** (`my_production_jobs`) instead of table access, so they can't see prices, balances or contact details.
- **No loader, no WebGL, still at rest.** It's a daily work tool; speed beats spectacle (awwwards "scale the theatre to the brief").
- **Palette: ivory/charcoal/muted gold, Bodoni Moda + Instrument Sans.** Owner's brief; Bodoni gives a fashion voice and is used only for titles and big money figures.
- **Libraries:** Base UI, Vaul, Sonner, dnd-kit, Zod, lucide-react. Accessible, maintained, touch- and keyboard-friendly.
- **Removed `upgrade-insecure-requests` from CSP.** Safari applied it to `http://localhost` and broke local/CI runs; HSTS enforces HTTPS in production.
- **HSTS without `preload`/`includeSubDomains`** until the production domain is final (reviewer finding).
- **GitHub Actions pinned to commit SHAs; gitleaks v3.** v2 stopped working when GitHub removed Node 20 runners (Sept 2026).
- **E2E on port 3100 against a production build**, so tests never hit a dev server left running on 3000.
- **2026-11-18 Invoice logo and payment details are business settings, not code.** The repo is public and multi-business, so each business uploads its own logo (private storage, no SVG) and types its own account details in Settings. The invoice VAT line uses the rate from the books on the first dispatch date (order date before dispatch), matching how revenue posts; the app still never assumes a rate.
- **2026-12-10 Anyone on the staff may count any stock; control is approval plus an audit trail.** The owner asked not to restrict counting by role "in case someone is off": production usually counts materials and the front office finished goods, but either can cover. Every list records who entered it and the owner who approved it, and nothing becomes stock until an owner approves. Costs stay optional (blank = unknown, never ₦0); selling prices stay owner-only, so staff may add products unpriced.
- **2026-12-10 One photo set and one measurement sheet per order, visible to production through the job.** Simpler for the front office than per-line sheets; production needs them to make the item but still sees no customer details or prices.
- **2026-12-10 Nobody changes their own role or access.** An owner demoted themselves by mistake and lost Settings. Role and access changes to your own membership now need another owner; invitations never lower an active owner.

## 2026-12-13 Orders can be edited after confirming; prices are required for stock

- **Owner:** staff must be able to edit an order after entering it and cancel it when needed. Confirmed orders were fixed ("cancel and re-enter"). Now Edit order works until anything is dispatched, and stock and production follow the edit in the same transaction. Work already done is never thrown away: removing an item already made is refused.
- **Owner:** each production job shows material prices and the cost of each item produced. Shown as **estimates** (planned materials at entered or average prices + labour + other); the stock ledger keeps valuing issues at moving average, so the books are unchanged.
- **Owner:** "Both should not be optional" for what is already in store: cost and selling price are required when counting stock and when adding a product. Because front office and production staff add products and count stock, they may enter a product's **first** prices; after that only owners change prices, as before. Staff who can't see costs still can't read them back.
- **Owner:** materials get a category from a fashion list (zips under Zips & fasteners, lining under Linings & interfacing), a required colour and price, and a code made from the category.


## 2026-12-14: custom pieces are shown apart from stock for sale

The owner keeps two inventories: ready-to-wear (company stock) and custom-made (for one customer). One-off pieces made for an order are listed under "Custom orders", never with ready-to-wear, and can't be counted onto stock lists. The ledger is unchanged: materials go to WIP at issue, the QC-passed piece is held until dispatch, and the books keep it as inventory until delivery, when revenue is recognised.

## 2026-12-30: counting stock doesn't wait for the cutover date

An empty cutover date silently stopped every quantity from being recorded. The date stays the owner's: they can set it in Settings, and if they haven't, approving the first list (an owner's action) sets it to that day. Quantities still become stock only with an owner's approval; until then they are shown as waiting. Rolls, packs and cones are units of their own because staff count that way and often don't know the metres in a roll.
