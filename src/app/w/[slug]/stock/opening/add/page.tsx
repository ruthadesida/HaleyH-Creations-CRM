import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { BackLink } from "@/components/back-link";
import { ToastOnParam } from "@/components/toast-on-param";
import { Card, PageHeader } from "@/components/ui/bits";
import { can, pageWorkspace } from "@/lib/dal";
import { formatDate } from "@/lib/dates";
import { getLocations } from "@/lib/stock";
import { createClient } from "@/lib/supabase/server";
import { EntryForm, type EntryItem } from "./entry-form";
import { MyList } from "./my-list";

export const metadata: Metadata = { title: "Add opening stock" };


async function Entry({ params, searchParams }: PageProps<"/w/[slug]/stock/opening/add">) {
  const { slug } = await params;
  const { item: startItem } = await searchParams;
  const { business, role, user } = await pageWorkspace(slug, can.countStock);
  const supabase = await createClient();
  const [{ data: b }, locations, { data: units }, { data: items }, { data: batch }, { data: unpriced }] = await Promise.all([
    supabase.from("businesses").select("cutover_date").eq("id", business.id).single(),
    getLocations(business.id),
    supabase.from("units").select("code, name, dimension").order("dimension"),
    supabase.from("stock_items").select("id, code, name, kind, base_unit, colour")
      .eq("business_id", business.id).is("archived_at", null).is("order_item_id", null).order("name").limit(5000),
    supabase.from("opening_batches").select("id, reference")
      .eq("business_id", business.id).eq("status", "entering").eq("created_by", user.id)
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.rpc("unpriced_stock_items", { p_business_id: business.id }),
  ]);
  const noPrice = new Set((unpriced ?? []) as string[]);

  if (!b?.cutover_date) {
    return (
      <Card className="p-5">
        <p className="font-medium">Set the cutover date first</p>
        <p className="mt-1 text-muted">Opening stock is dated on the day this app takes over.</p>
        {can.own(role)
          ? <Link href={`/w/${slug}/settings`} className="mt-3 inline-block font-medium text-gold-ink underline underline-offset-4">Go to Settings</Link>
          : <p className="mt-3 text-sm">Ask an owner to set it in Settings.</p>}
      </Card>
    );
  }

  const { data: lines } = batch
    ? await supabase.from("opening_batch_lines")
      .select("id, line_no, stock_item_id, new_item, location_id, quantity, unit, stock_items(code, name)")
      .eq("batch_id", batch.id).order("line_no", { ascending: false })
    : { data: [] };
  const withCost = batch ? new Set((await supabase.rpc("opening_lines_with_cost", { p_batch_id: batch.id })).data ?? []) : new Set<number>();

  const usable = locations.filter((l) => !l.archived_at && l.kind !== "quarantine" && l.kind !== "external_maker");
  const preferred = role === "front_office" ? "showroom" : "store";
  const defaultLocation = (usable.find((l) => l.kind === preferred) ?? usable[0])?.id ?? "";
  // New materials already in this list can be counted at another place too.
  const pending: EntryItem[] = [];
  for (const l of lines ?? []) {
    const n = l.new_item as { code?: string; name?: string; kind?: string; base_unit?: string } | null;
    if (n?.code && !pending.some((p) => p.code === n.code)) {
      pending.push({ id: null, code: n.code, name: n.name ?? n.code, kind: n.kind ?? "raw_material", base_unit: n.base_unit ?? "pc", colour: null });
    }
  }
  const locName = new Map(locations.map((l) => [l.id, l.name]));

  return (
    <>
      <ToastOnParam messages={{ listed: "Item saved and added to your list below. Send the list when you've finished counting." }} />
      <p className="mb-5 text-muted">
        Count what you have now. It will be dated <strong className="text-ink">{formatDate(b.cutover_date)}</strong> (the cutover date) and
        counts as stock only after an owner approves your list. Enter what each unit cost the business, and for a product with no selling price yet, what it sells for.
      </p>
      <EntryForm
        slug={slug}
        items={[...pending, ...(items ?? []).map((i) => ({ ...i, id: i.id as string | null, unpriced: noPrice.has(i.id) }))]}
        units={units ?? []}
        locations={usable.map((l) => ({ id: l.id, name: l.name }))}
        defaultLocation={defaultLocation}
        initialItemId={typeof startItem === "string" ? startItem : undefined}
      />
      <MyList
        slug={slug}
        batch={batch}
        lines={(lines ?? []).map((l) => {
          const n = l.new_item as { code?: string; name?: string } | null;
          return {
            id: l.id, lineNo: l.line_no, name: l.stock_items?.name ?? n?.name ?? "Item", isNew: !l.stock_item_id,
            location: locName.get(l.location_id) ?? "", quantity: Number(l.quantity), unit: l.unit, hasCost: withCost.has(l.line_no),
          };
        })}
      />
    </>
  );
}

export default function Page(props: PageProps<"/w/[slug]/stock/opening/add">) {
  return (
    <div className="mx-auto max-w-2xl">
      <Suspense><Back params={props.params} /></Suspense>
      <PageHeader title="Add opening stock" />
      <Suspense fallback={<div className="h-96 animate-pulse rounded-[var(--radius-card)] bg-ink/5" />}>
        <Entry {...props} />
      </Suspense>
    </div>
  );
}

async function Back({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <BackLink href={`/w/${slug}/stock/opening`}>Opening stock</BackLink>;
}
