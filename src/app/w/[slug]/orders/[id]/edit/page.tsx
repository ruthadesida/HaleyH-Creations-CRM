import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BackLink } from "@/components/back-link";
import { PageHeader } from "@/components/ui/bits";
import { ButtonLink } from "@/components/ui/button";
import { can, pageWorkspace } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { OrderForm, type Line } from "../../new/order-form";

export const metadata: Metadata = { title: "Edit order" };

const naira = (kobo: number | null | undefined) => (kobo ? String(kobo / 100) : "");

async function EditOrder({ params }: PageProps<"/w/[slug]/orders/[id]/edit">) {
  const { slug, id } = await params;
  const { business } = await pageWorkspace(slug, can.office);
  const supabase = await createClient();
  const { data: o } = await supabase.from("orders")
    .select("id, order_number, status, confirmed_at, fulfilment_stage, promised_date, discount_minor, delivery_fee_minor, delivery_method, delivery_address, delivery_city, delivery_state, delivery_instructions, internal_notes, customers(full_name)")
    .eq("id", id).eq("business_id", business.id).maybeSingle();
  if (!o) notFound();
  const { data: paid } = await supabase.from("order_summaries").select("net_paid_minor").eq("id", id).maybeSingle();
  const { data: items } = await supabase.from("order_items")
    .select("id, variant_id, description, size, colour, quantity, unit_price_minor, item_type, dispatched_quantity")
    .eq("order_id", id).order("created_at").order("id");
  const out = (items ?? []).some((i) => i.dispatched_quantity > 0) || o.fulfilment_stage === "dispatched" || o.fulfilment_stage === "delivered";
  if (o.status === "cancelled" || out) {
    return (
      <div className="flex flex-col items-start gap-4">
        <BackLink href={`/w/${slug}/orders/${id}`}>{o.order_number}</BackLink>
        <p>{o.status === "cancelled" ? "This order is cancelled, so it can't be edited." : "Some items have already gone out, so this order can't be edited. Record a return or an exchange instead."}</p>
        <ButtonLink href={`/w/${slug}/orders/${id}`} variant="secondary">Back to {o.order_number}</ButtonLink>
      </div>
    );
  }
  const [{ data: variants }, { data: availability }] = await Promise.all([
    supabase.from("product_variants").select("id, size, colour, length, sku, price_minor, products!inner(name, base_price_minor, default_item_type, archived_at), stock_items(id)")
      .eq("business_id", business.id).is("archived_at", null).is("products.archived_at", null),
    supabase.from("stock_availability").select("stock_item_id, available").eq("business_id", business.id),
  ]);
  const avail = new Map((availability ?? []).map((a) => [a.stock_item_id, Number(a.available)]));
  const options = (variants ?? []).map((v) => {
    const p = v.products;
    const stockId = Array.isArray(v.stock_items) ? v.stock_items[0]?.id : (v.stock_items as { id: string } | null)?.id;
    return {
      id: v.id, product: p.name, label: [v.size, v.colour, v.length].filter(Boolean).join(" / "),
      price: (v.price_minor ?? p.base_price_minor) || null, size: v.size, colour: v.colour,
      available: stockId ? avail.get(stockId) ?? 0 : 0, madeToOrder: p.default_item_type === "made_to_order",
    };
  }).sort((a, b) => a.product.localeCompare(b.product) || a.label.localeCompare(b.label));
  const lines: Line[] = (items ?? []).map((i, n) => ({
    key: n, id: i.id, variant: i.variant_id ?? "", description: i.description, size: i.size ?? "", colour: i.colour ?? "",
    quantity: String(i.quantity), price: String(i.unit_price_minor / 100), item_type: i.item_type,
  }));
  return (
    <>
      <BackLink href={`/w/${slug}/orders/${id}`}>{o.order_number}</BackLink>
      <PageHeader title={`Edit ${o.order_number}`} description="Change the items, prices, dates or delivery. Nothing has gone out yet, so the whole order can change." />
      <OrderForm slug={slug} currency={business.currency} variants={options}
        edit={{
          orderId: id, customerName: o.customers?.full_name ?? "", confirmed: Boolean(o.confirmed_at), lines, paid: Number(paid?.net_paid_minor ?? 0),
          discount: naira(o.discount_minor), fee: naira(o.delivery_fee_minor), method: o.delivery_method ?? "",
          promised_date: o.promised_date ?? "", address: o.delivery_address ?? "", city: o.delivery_city ?? "",
          state: o.delivery_state ?? "", instructions: o.delivery_instructions ?? "", notes: o.internal_notes ?? "",
        }} />
    </>
  );
}

export default function Page(props: PageProps<"/w/[slug]/orders/[id]/edit">) {
  return (
    <div className="mx-auto max-w-3xl">
      <Suspense fallback={<div className="h-96 animate-pulse rounded-[var(--radius-card)] bg-ink/5" />}>
        <EditOrder {...props} />
      </Suspense>
    </div>
  );
}
