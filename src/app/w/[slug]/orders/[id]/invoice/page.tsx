import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BackLink } from "@/components/back-link";
import { InvoiceSheet } from "@/components/invoice-sheet";
import { PrintButton } from "@/components/print-button";
import { can, pageWorkspace } from "@/lib/dal";
import { vatIncluded } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Invoice" };

async function Invoice({ params }: PageProps<"/w/[slug]/orders/[id]/invoice">) {
  const { slug, id } = await params;
  const { business } = await pageWorkspace(slug, can.office);
  const supabase = await createClient();
  const { data: o } = await supabase.from("order_summaries")
    .select("*, customers(full_name, phone, email, address_line, city, state)").eq("id", id).eq("business_id", business.id).maybeSingle();
  if (!o) notFound();
  const [{ data: items }, { data: b }, { data: firstDispatch }] = await Promise.all([
    supabase.from("order_items").select("id, description, quantity, unit_price_minor").eq("order_id", id).order("created_at"),
    supabase.from("businesses").select("logo_path, payment_details, tax_id").eq("id", business.id).single(),
    supabase.from("order_dispatches").select("dispatched_on").eq("order_id", id).eq("business_id", business.id)
      .order("dispatched_on").limit(1).maybeSingle(),
  ]);
  // The VAT the price includes, at the rate the owner set in the books: on the dispatch date, as the books post
  // it, or the order date before anything is dispatched (0 when not charging VAT).
  const { data: rate, error: vatError } = await supabase.rpc("invoice_vat_rate", {
    p_business_id: business.id, p_date: firstDispatch?.dispatched_on ?? o.order_date!,
  });
  if (vatError) throw new Error("Couldn't work out the VAT for this invoice.");
  const vatRate = Number(rate ?? 0);
  const vat = vatIncluded(o.total_minor ?? 0, vatRate);
  const balance = Math.max(o.balance_minor ?? 0, 0);
  const quote = !o.confirmed_at;

  const cancelled = o.status === "cancelled";

  return (
    <div className="mx-auto max-w-3xl">
      <div className="print:hidden">
        <BackLink href={`/w/${slug}/orders/${id}`}>{o.order_number}</BackLink>
        <div className="mb-6 flex flex-wrap gap-2"><PrintButton /></div>
      </div>
      <InvoiceSheet
        slug={slug} title={quote ? "Quotation" : "Invoice"} number={o.order_number!}
        status={cancelled ? "cancelled" : quote ? "quote" : balance === 0 ? "paid" : "due"}
        businessName={business.name} logoPath={b?.logo_path} taxId={b?.tax_id} customer={o.customers}
        issuedLabel={quote ? "Date" : "Issued"} issuedOn={o.order_date!} readyBy={o.promised_date} lines={items ?? []}
        subtotal={o.subtotal_minor ?? 0} discount={o.discount_minor ?? 0} delivery={o.delivery_fee_minor ?? 0} total={o.total_minor ?? 0}
        vat={vat} vatRate={vatRate} paid={quote ? null : o.net_paid_minor ?? 0} balance={quote ? null : balance}
        paymentDetails={!quote && !cancelled && balance > 0 ? b?.payment_details : null}
        closing={quote ? "We look forward to making this for you." : cancelled ? "This order was cancelled." : "Thank you for your order."}
        footnote={quote ? "This is a quotation, not a request for payment." : undefined} currency={business.currency}
      />
    </div>
  );
}

export default function Page(props: PageProps<"/w/[slug]/orders/[id]/invoice">) {
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-[var(--radius-card)] bg-ink/5" />}>
      <Invoice {...props} />
    </Suspense>
  );
}
