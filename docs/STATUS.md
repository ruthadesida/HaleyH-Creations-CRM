# Feature status

What works, what's a placeholder, and what still needs configuration. Update this whenever a feature changes state. Phases refer to Spec 2 (`docs/GAP-ANALYSIS.md`).

_Last updated: 2026-12-30 (migrations 0048–0056)_

Legend: ✅ works and tested · 🧪 built, verification pending · 🚧 in progress · ⬜ not started · ⚙️ needs configuration · 🔌 external integration (not connected) · 🙈 hidden in the UI until built

## Platform

| Feature | Status | Notes |
|---|---|---|
| Next.js 16 app, security headers | ✅ | CSP still allows inline scripts; nonces in Phase 4 |
| CI pipeline | ✅ | Dependency review needs the GitHub dependency graph ⚙️ |
| Supabase project | ✅ | Dev project; migrations 0001–0021 applied |
| Sign up / in / out / reset | ✅ | |
| Database outage handling | ✅ | 2026-12-07: "Temporarily unavailable" page within ~6 s instead of a 30 s hang; sign-in says the system is unavailable |
| Security check (Cloudflare Turnstile) | ⚙️ | Built 2026-11-24; shows once `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set in Vercel, enforced once CAPTCHA protection is on in Supabase (`docs/DEPLOY.md`) |
| Auth emails | ⚙️ | Default Supabase emails only reach Supabase team members; custom SMTP for more |
| Backups / restore | ⚙️ | Nightly encrypted backup workflow ready; needs two GitHub secrets (`docs/BACKUPS.md`). Restore tested in CI (Spec 2 test O) |
| Hosting | ⚙️ | Not deployed |
| Signed-in browser tests | ✅ | Every signed-in screen at 6 viewports + the Phase 1 workflow with four roles, in CI against a local Supabase |

## Access and workspace (Phase 1)

| Feature | Status | Notes |
|---|---|---|
| Business isolation (RLS) | ✅ | Database-tested |
| Roles: owners with titles, front office, production manager | ✅ | Database-tested; owner-granted cost visibility |
| Staff invites (link), roles, titles, deactivate | 🧪 | UI built; invite RPCs database-tested |
| Makers directory (no login) | 🧪 | |
| Business settings, cutover date, closed period | 🧪 | Closed period database-tested |
| Demo workspace | ✅ | |

## Inventory (Phase 1)

| Feature | Status | Notes |
|---|---|---|
| Units and conversions | ✅ | Yards↔metres etc.; pieces never mix with metres or pairs |
| Materials and packaging catalogue | 🧪 | |
| Products with variants (SKU, size, colour, length, price) | 🧪 | Variant stock items created automatically (database-tested) |
| Suppliers, locations (incl. external maker) | 🧪 | |
| Inventory ledger: posting, idempotency, no negative stock, reversal | ✅ | Spec 2 tests A, L, M (single-session), N |
| Stock levels, item history, movements | 🧪 | On hand; production reservations are counted in availability (job screens); sales reservations arrive in Phase 3 |
| Transfers | ✅ | Database-tested; UI built |
| Counts and write-offs with owner approval | ✅ | Database-tested; UI built |
| Opening stock import (template, mapping, preview, approval, reversal) | ✅ | Database-tested; UI built |
| Moving average valuation | ✅ | `docs/COSTING.md` |

### Material quantities (2026-12-30, migration 0056)
- **Works (CI-tested):** Enter quantities for many materials on one page; roll, pack and cone units; waiting-for-approval figures on Stock and in Stock by location; counting without a cutover date; material codes and required prices (0052); ready-to-wear and custom pieces kept apart (0055); products saved whole, archived and restored by owners.
- **Not verified:** on a real phone by a person.

### Stock counting on the phone (2026-12-10)
- **Works:** Opening stock → Add items: any staff member counts items one by one (search or new material, unit conversion, optional cost), the list saves as they go, Send for approval, owner approves or sends it back to fix (problem lines are marked). The same item can't be counted on two open lists. Products can be added without a selling price by any staff member (owners price them).
- **Not built:** editing a line (remove it and add it again); counting by barcode.

## Purchasing (Phase 2)

| Feature | Status | Notes |
|---|---|---|
| Purchase requests (production manager) and owner approval | ✅ | Database-tested; browser workflow test |
| Goods received: partial, rejected with reason, retries | ✅ | Spec 2 test B; browser workflow test |
| Freight / landed cost shared by value | ✅ | Database-tested |
| Quick purchase (no order) | ✅ | Needs cost permission; database-tested |
| Supplier returns | ✅ | Database-tested; UI built |
| Supplier bills, payments ("Recorded manually"), balances | ✅ | Owners only; payments never change stock |
| Receipt reversal | ✅ | Owner; reopens order quantities |

## Production (Phase 2)

| Feature | Status | Notes |
|---|---|---|
| Recipes (BOMs) with versions, wastage, per-variant lines, one-off specs | ✅ | Jobs copy the recipe used |
| Production jobs, maker assignment, due dates | ✅ | Production manager's home screen; **New from orders** list with Pick up, and a 3-step start card on the job; several materials picked from stock at once |
| Reserve materials with shortage list, link to raise a purchase request | ✅ | Spec 2 test C |
| Issue to job (consumed once, value into WIP), return unused | ✅ | Spec 2 tests C, D, F |
| External makers: materials held by the maker stay business stock | ✅ | Spec 2 test L |
| QC checklists (editable), inspections, rework, rejected to Quarantine | ✅ | Spec 2 test E |
| Job costs, WIP value, finished-goods cost | ✅ | Owners / permitted production managers; `docs/COSTING.md` |
| Maker fee approval and payments | ✅ | Owners only |
| Job sheets (printable), attachments, partial close of a job | ⬜ | Phase 4 / later |

## Sales and fulfilment (Phase 3)

| Feature | Status | Notes |
|---|---|---|
| Quotations (not sales, reserve nothing) | ✅ | Database-tested; browser workflow test |
| Confirm order: reserve available stock, linked production job for the rest | ✅ | Spec 2 test G; no duplicate jobs or reservations. Typed-in made-to-order items get a job too (0046) |
| Customer payments and deposits ("Recorded manually"); refunds and voids (owners) | ✅ | Spec 2 test H |
| Dispatch: partial, from QC-passed stock only, reservation used first; owner approval when money is owed | ✅ | Spec 2 tests G, I, M |
| Delivery confirmation | ✅ | |
| Cancellation releases reservations; unstarted jobs cancelled, started jobs finish for stock | ✅ | Spec 2 test J |
| Customer returns and exchanges → Quarantine → inspection (restock or scrap) | ✅ | Spec 2 test K (refunds never restock) |
| Edit a confirmed order until dispatch; cancel (0048) | ✅ | Reservations and jobs follow the change |
| Repair invoice (print or save as PDF) | 🧪 | Same layout and settings as the order invoice |
| Invoice / quotation (print or save as PDF) | ✅ | Logo, TIN and "How to pay" from Settings → Invoices (owner-entered; hidden when blank). "Includes VAT at X%" when the books charge VAT on the invoice date |
| Estimated gross profit per order (owners) | ✅ | Labelled estimated; flagged when costs are missing |
| Order edits after confirmation | ⬜ | Cancel and re-create for now |
| Exchange linked to its replacement order (both orders show the link) | ✅ | Front office or owner; same customer only |
| Returns to inspect list for production (Production → Returns to inspect) | ✅ | No customer, price or payment details |

### Order photos and measurements (2026-12-10)
- **Works:** photos of the wanted item on the order (camera or gallery; archived, never deleted) and one measurement sheet per order (inches or cm, 20 standard measurements + notes). The production manager sees both on the order's job.
- **Not built:** photos or measurements per item line (one set per order); saving the sheet back to the customer's profile; adding photos while creating the order (add them on the order page right after).

## Reports and tools (Phase 4)

| Feature | Status | Notes |
|---|---|---|
| Reports with definitions, date filters and CSV export (17 reports) | ✅ | Role-limited in the database; costs/profit/supplier money only for permitted roles |
| Owner overview on Today | ✅ | Cash, confirmed and fulfilled sales, estimated gross profit, balances, stock value, WIP, overdue jobs, shortages |
| Notifications (bell + page) | ✅ | Worked out live from the records, by role |
| Global search (customers, orders, items, jobs, POs) | ✅ | By role; production never sees customers |
| Printable job sheets | ✅ | No prices; customer first name and measurements only for order jobs |
| Message templates (WhatsApp, prepared only) | ✅ | Owners edit; staff check and send themselves |
| CSV import: customers, products (external IDs, preview, idempotent) | ✅ | Orders/payments not imported (would double-count). Zoho contacts: MobilePhone is used when Phone is blank |
| Backup/restore | ✅ / ⚙️ | Restore proven in CI; nightly backup needs secrets |
| Live Zoho / WooCommerce / payment provider integrations | 🔌 | Not connected (Settings → Integrations says so) |

## CRM

| Feature | Status | Notes |
|---|---|---|
| Dashboard (front office) | ✅ | Order and money cards live; order value counts confirmed orders only |
| Customers + duplicate warning | ✅ | |
| Enquiries list + pipeline | ✅ | |
| Follow-up tasks | 🙈 | Later (enquiry follow-ups and notifications cover the daily need) |
| "Open in WhatsApp" | ✅ | Opens WhatsApp only |

## Books (Phase A of `docs/ACCOUNTING.md`)

| Feature | Status | Notes |
|---|---|---|
| Set up the books (first year, imported or live; incorporation date; VAT and owner-entered rate) | ✅ | Owners only, under More → Books |
| Chart of accounts: standard template **or the owner's own chart imported at setup** (Zoho Books CSV or any CSV with name, code, type), reviewed account by account with suggested app roles; add, rename, recode, archive later | ✅ | System accounts keep their code and can't be archived |
| Import a trial balance (CSV, previewed, must balance) | ✅ | Imported years only; one journal per import, so a year split at incorporation keeps both parts |
| Opening adjustments: stock (opening and closing), fixed asset left out (with catch-up depreciation), other journal | ✅ | Listed separately; trial balance shows draft, adjustments and adjusted figures |
| Manual journals, reversals | ✅ | Never edited or deleted |
| Month close (lock date), year-end close and reopen | ✅ | Closing moves profit to retained earnings and opens the next year |
| Trial balance, account ledger | ✅ | Marked "Not audited" |
| Automatic journals from sales, payments, refunds, returns, repairs, purchases, supplier and maker money, stock and production | ✅ | Phase B: from the first live year; never blocks the record; problems listed with a retry; Post existing records is safe to repeat |
| Checks: stock in the books vs stock records (with one-click match), WIP, goods received not invoiced, unposted records | ✅ | Books → Checks |
| Where payments land (per payment method) and VAT start date | ✅ | Books overview |
| Expenses with receipt photos: front office records, owner approves; paid by bank, a director personally, or later; void | ✅ | Phase C; menu → Expenses |
| Bank, cash and POS accounts; statement CSV import (column guess, preview, no duplicates); match, auto-match, post a line, set aside; reconcile and lock | ✅ | Phase C; Books → Bank and cash. Statements are imported files: not a bank connection |
| Tax: VAT summary with documents, VAT returns (offset and payment), PAYE/WHT/pension/CIT payments | ✅ | Phase D; Books → Tax. Filing stays manual |
| Payroll: staff list, monthly pay runs with owner-entered deductions, payslips | ✅ | Books → Payroll; no tax tables |
| Fixed asset register, depreciation run, disposal | ✅ | Books → Fixed assets |
| Loans and repayments, director money, share capital | ✅ | Books → Loans and directors |
| Financial statements: profit or loss, balance sheet, cash flow, changes in equity, with comparisons; print and CSV | ✅ | Phase E; Books → Statements. "Not audited" |
| Aged receivables (per order/repair) and payables (per supplier) | ✅ | Books → Aged balances |
| Month-end checklist and Close the month | ✅ | Books → Month end. Stock count is the owner's own check |
| Year-end checklist and Close the year | ✅ | Phase F; Books → Year end |
| Annual accounts: written notes, directors' approval, pack (print/PDF and Excel) with figure notes, accountant's review sign-off | ✅ | Books → Annual accounts. Reviewed, never "audited" |
| Accountant role | 🙈 | Deferred: both directors are owners; added when an outside accountant needs access |

## Later phases

| Feature | Phase |
|---|---|

## Integrations (none connected)

WhatsApp Business API, Zoho, WooCommerce, Instagram, payment provider: 🔌 not connected. Subscriptions are managed manually.
