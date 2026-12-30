import { AlertTriangle, ArrowLeftRight, ChevronRight, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { FilterPills, SearchBar } from "@/components/search-bar";
import { Card, Chip, EmptyState, Money, PageHeader } from "@/components/ui/bits";
import { ButtonLink } from "@/components/ui/button";
import { can, pageWorkspace } from "@/lib/dal";
import { cleanSearch } from "@/lib/search";
import { canViewCosts, formatQty, getLocations } from "@/lib/stock";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Stock" };

// Ready-to-wear is the company's own stock for sale. Custom orders are pieces made for one customer's order:
// they are never stock for sale, so they get their own tab.
const KINDS = { finished_good: "Ready-to-wear", custom: "Custom orders", raw_material: "Raw materials", packaging: "Packaging" } as const;
const JOB_STATE: Record<string, string> = { planned: "Being made · planned", allocated: "Being made · materials reserved", in_progress: "Being made", in_qc: "Being made · in QC" };
type Kind = keyof typeof KINDS;

/** What stands between a count and the stock list, with the button that settles it. */
function StockTodo({ base, toApprove, mine, uncounted }: { base: string; toApprove: [string, string][]; mine: number; uncounted: number }) {
  const rows = [
    ...toApprove.map(([id, reference]) => ({ key: id, text: `Stock list ${reference} is waiting for your approval. Its quantities count once you approve it.`, href: `${base}/opening/${id}`, label: "Check and approve" })),
    ...(mine ? [{ key: "mine", text: `You have ${mine} counted ${mine === 1 ? "item" : "items"} on a list you haven't sent. An owner can't approve it until you do.`, href: `${base}/opening/add`, label: "Finish and send" }] : []),
    ...(uncounted ? [{ key: "uncounted", text: `${uncounted} ${uncounted === 1 ? "material has" : "materials have"} no quantity recorded yet, so ${uncounted === 1 ? "it shows" : "they show"} as 0.`, href: `${base}/opening/quick`, label: "Enter quantities" }] : []),
  ];
  if (!rows.length) return null;
  return (
    <ul className="mb-5 flex flex-col gap-3">
      {rows.map((r) => (
        <li key={r.key} className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-gold/40 bg-gold/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <p>{r.text}</p>
          <ButtonLink href={r.href} variant="primary" className="shrink-0">{r.label}</ButtonLink>
        </li>
      ))}
    </ul>
  );
}

async function StockLevels({ params, searchParams }: PageProps<"/w/[slug]/stock">) {
  const { slug } = await params;
  const sp = await searchParams;
  const { business, role, user } = await pageWorkspace(slug, (r) => can.office(r) || can.production(r));
  const production = can.production(role);
  // Everyone may look at every kind (so cover is possible when someone is off); each role starts on its own.
  const kind: Kind = typeof sp.kind === "string" && sp.kind in KINDS ? (sp.kind as Kind) : production ? "raw_material" : "finished_good";
  const q = cleanSearch(sp.q);
  const low = sp.low === "1";

  const supabase = await createClient();
  let itemsQuery = supabase.from("stock_items")
    .select("id, kind, code, name, category, colour, base_unit, reorder_level, cost_missing")
    .eq("business_id", business.id).eq("kind", kind === "custom" ? "finished_good" : kind).is("archived_at", null).order("name").limit(500);
  if (kind === "custom") itemsQuery = itemsQuery.not("order_item_id", "is", null);
  else if (kind === "finished_good") itemsQuery = itemsQuery.is("order_item_id", null);
  if (q) itemsQuery = itemsQuery.or(`name.ilike.*${q}*,code.ilike.*${q}*`);
  const [{ data: items }, { data: balances }, locations, showCosts, { data: waiting }, { data: uncounted }] = await Promise.all([
    itemsQuery,
    supabase.from("stock_balances").select("stock_item_id, location_id, on_hand").eq("business_id", business.id),
    getLocations(business.id),
    canViewCosts(business.id, user.id, role),
    // Counted, but not stock until an owner approves the list.
    supabase.from("opening_batch_lines").select("stock_item_id, qty_base, batch_id, opening_batches!inner(status, reference, created_by)")
      .eq("business_id", business.id).in("opening_batches.status", ["entering", "draft"]).limit(5000),
    production ? supabase.rpc("materials_to_count", { p_business_id: business.id }) : { data: null },
  ]);
  const waitingByItem = new Map<string, number>();
  for (const l of waiting ?? []) if (l.stock_item_id) waitingByItem.set(l.stock_item_id, (waitingByItem.get(l.stock_item_id) ?? 0) + Number(l.qty_base));
  // Lists to act on: an owner approves what was sent; whoever is still counting sends their own.
  const toApprove = can.own(role)
    ? [...new Map((waiting ?? []).filter((l) => l.opening_batches.status === "draft").map((l) => [l.batch_id, l.opening_batches.reference]))]
    : [];
  const mine = (waiting ?? []).filter((l) => l.opening_batches.status === "entering" && l.opening_batches.created_by === user.id).length;
  const values = showCosts
    ? (await supabase.rpc("stock_valuation", { p_business_id: business.id })).data ?? []
    : [];

  const locName = new Map(locations.map((l) => [l.id, l.name]));
  const quarantine = new Set(locations.filter((l) => l.kind === "quarantine").map((l) => l.id));
  const byItem = new Map<string, { location: string; qty: number; quarantine: boolean }[]>();
  for (const b of balances ?? []) {
    const list = byItem.get(b.stock_item_id!) ?? [];
    list.push({ location: locName.get(b.location_id!) ?? "Unknown", qty: Number(b.on_hand), quarantine: quarantine.has(b.location_id!) });
    byItem.set(b.stock_item_id!, list);
  }
  // Availability for the items on this tab only (the view adds up the ledger per item).
  const listedIds = (items ?? []).map((i) => i.id);
  const { data: availability } = listedIds.length
    ? await supabase.from("stock_availability").select("stock_item_id, reserved, available").eq("business_id", business.id).in("stock_item_id", listedIds)
    : { data: [] };
  const reservedByItem = new Map((availability ?? []).map((a) => [a.stock_item_id!, { reserved: Number(a.reserved ?? 0), available: Number(a.available ?? 0) }]));
  // Custom pieces: the job making each one, and the order it is for.
  const { data: customJobs } = kind === "custom" && listedIds.length
    ? await supabase.from("production_jobs").select("id, number, status, finished_item_id").in("finished_item_id", listedIds)
    : { data: [] };
  const jobByItem = new Map((customJobs ?? []).map((j) => [j.finished_item_id!, j]));
  const { data: customOrders } = kind === "custom" && listedIds.length
    ? await supabase.from("stock_items").select("id, order_items(orders(order_number, status))").in("id", listedIds)
    : { data: [] };
  const orderByItem = new Map((customOrders ?? []).map((c) => [c.id, c.order_items?.orders?.order_number ?? null]));
  const orderCancelled = new Set((customOrders ?? []).filter((c) => c.order_items?.orders?.status === "cancelled").map((c) => c.id));
  const customState = (id: string, locs: { qty: number; quarantine: boolean }[]) => {
    const j = jobByItem.get(id);
    // Pieces QC rejected wait in Quarantine: they are not ready for anyone.
    const ready = locs.filter((l) => !l.quarantine).reduce((s, l) => s + l.qty, 0);
    const held = locs.filter((l) => l.quarantine).reduce((s, l) => s + l.qty, 0);
    if (ready > 0) return orderCancelled.has(id)
      ? { label: "Order cancelled · piece kept", tone: "warn" as const }
      : { label: "Ready for the customer", tone: "success" as const };
    if (held > 0) return { label: "In quarantine", tone: "warn" as const };
    if (!j || j.status === "cancelled") return { label: "Cancelled", tone: "neutral" as const };
    if (j.status === "completed") return { label: "Delivered", tone: "neutral" as const };
    return { label: JOB_STATE[j.status] ?? "Being made", tone: "info" as const };
  };
  const valueByItem = new Map<string, number>();
  for (const v of values) valueByItem.set(v.stock_item_id, (valueByItem.get(v.stock_item_id) ?? 0) + Number(v.value_kobo));

  let rows = (items ?? []).map((i) => {
    const locs = byItem.get(i.id) ?? [];
    const total = locs.reduce((s, l) => s + l.qty, 0);
    const reorder = i.reorder_level !== null && total <= Number(i.reorder_level);
    return { ...i, locs, total, reorder, hold: reservedByItem.get(i.id) };
  });
  if (low) rows = rows.filter((r) => r.reorder);
  const base = `/w/${slug}/stock`;
  // Only the items listed on this tab.
  const totalValue = rows.reduce((s, r) => s + (valueByItem.get(r.id) ?? 0), 0);

  return (
    <>
      <StockTodo base={base} toApprove={toApprove} mine={mine} uncounted={kind === "raw_material" || kind === "packaging" ? (uncounted ?? []).length : 0} />
      <div className="mb-5 flex flex-col gap-3">
        <FilterPills name="kind" base={base} current={kind} options={(Object.keys(KINDS) as Kind[]).map((k) => ({ value: k, label: KINDS[k] }))} />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <SearchBar placeholder="Search name or code" className="flex-1" />
          {(kind === "raw_material" || kind === "packaging") && (
            <Link href={low ? `${base}?kind=${kind}` : `${base}?kind=${kind}&low=1`}
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-ink/5 px-4 text-sm hover:bg-ink/10">
              <AlertTriangle aria-hidden className="size-4 text-warn" /> {low ? "Show all" : "At or below reorder level"}
            </Link>
          )}
        </div>
      </div>

      {kind === "custom" ? (
        <p className="mb-3 text-sm text-muted">
          Pieces made for a customer&rsquo;s order. They are not stock for sale. While being made, their materials sit in work in progress;
          once QC passes, the piece waits here for its customer until it is delivered.
          {showCosts && values.length > 0 && <> Value of finished pieces waiting: <Money minor={Math.round(totalValue)} currency={business.currency} className="font-medium text-ink" />.</>}
        </p>
      ) : (
      <p className="mb-3 text-sm text-muted">
        Physical stock on hand. Where some is reserved or waiting in Quarantine, the row also shows how much is available.
        {showCosts && values.length > 0 && <> Value of the items listed (moving average cost): <Money minor={Math.round(totalValue)} currency={business.currency} className="font-medium text-ink" />.</>}
      </p>
      )}

      {rows.length === 0 ? (
        <EmptyState title={q || low ? "Nothing matches" : `No ${KINDS[kind].toLowerCase()} yet`}
          action={production && (kind === "raw_material" || kind === "packaging") && !q && !low
            ? <ButtonLink href={`${base}/items/new?kind=${kind}`} variant="gold"><Plus aria-hidden /> Add an item</ButtonLink>
            : kind === "finished_good" && can.countStock(role) && !q && !low
              ? <ButtonLink href={`${base}/products/new`} variant="gold"><Plus aria-hidden /> Add a product</ButtonLink>
              : undefined}>
          {kind === "custom" ? "Custom-made items on confirmed orders appear here while they are made."
            : kind === "finished_good" ? "Ready-to-wear stock comes from your products and their variants." : "Add materials here, or import them with your opening stock."}
        </EmptyState>
      ) : (
        <Card>
          <ul>
            {rows.map((r) => (
              <li key={r.id} className="border-b border-line last:border-b-0">
                <Link href={`${base}/items/${r.id}`}
                  className="grid min-h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 hover:bg-ink/[0.03] active:bg-ink/5 sm:px-5">
                  <span className="min-w-0">
                    <span className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{r.name}</span>
                    <span className="block truncate text-sm text-muted">
                      {kind === "custom" && [orderByItem.get(r.id), jobByItem.get(r.id)?.number].filter(Boolean).join(" · ")}
                      {kind !== "custom" && r.code}{kind !== "custom" && r.locs.length > 0 && ` · ${r.locs.map((l) => `${l.location}: ${formatQty(l.qty)}`).join(" · ")}`}
                    </span>
                  </span>
                  {kind === "custom" ? (
                    <span className="flex items-center gap-3 text-right">
                      <Chip tone={customState(r.id, r.locs).tone}>{customState(r.id, r.locs).label}</Chip>
                      <ChevronRight aria-hidden className="size-4 text-muted" />
                    </span>
                  ) : (
                  <span className="flex items-center gap-3 text-right">
                    <span>
                      <span className="tabular block font-medium">{formatQty(r.total, r.base_unit)}</span>
                      {waitingByItem.has(r.id) && (
                        <span className="tabular block text-sm text-gold-ink">+{formatQty(waitingByItem.get(r.id)!, r.base_unit)} waiting for approval</span>
                      )}
                      {r.hold && r.hold.available !== r.total && (
                        <span className="tabular block text-sm text-muted">{formatQty(r.hold.available, r.base_unit)} available</span>
                      )}
                      {showCosts && valueByItem.has(r.id) && (
                        <Money minor={Math.round(valueByItem.get(r.id)!)} currency={business.currency} className="block text-sm text-muted" />
                      )}
                    </span>
                    {r.reorder && <Chip tone="warn">Reorder</Chip>}
                    {showCosts && r.cost_missing && <Chip tone="neutral">Cost missing</Chip>}
                    <ChevronRight aria-hidden className="size-4 text-muted" />
                  </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

async function Actions({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { role } = await pageWorkspace(slug, (r) => can.office(r) || can.production(r));
  if (!can.production(role)) {
    return can.countStock(role)
      ? <ButtonLink href={`/w/${slug}/stock/opening/add`} variant="gold"><Plus aria-hidden /> Add opening stock</ButtonLink>
      : null;
  }
  return (
    <>
      <ButtonLink href={`/w/${slug}/stock/opening/add`} variant="secondary"><Plus aria-hidden /> Add opening stock</ButtonLink>
      <ButtonLink href={`/w/${slug}/stock/transfer`} variant="secondary"><ArrowLeftRight aria-hidden /> Move stock</ButtonLink>
      <ButtonLink href={`/w/${slug}/stock/items/new`} variant="gold"><Plus aria-hidden /> Add material</ButtonLink>
    </>
  );
}

export default function StockPage(props: PageProps<"/w/[slug]/stock">) {
  return (
    <>
      <PageHeader title="Stock" actions={<Suspense><Actions params={props.params} /></Suspense>} />
      <Suspense fallback={<div className="h-72 animate-pulse rounded-[var(--radius-card)] bg-ink/5" />}>
        <StockLevels {...props} />
      </Suspense>
    </>
  );
}
