import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BackLink } from "@/components/back-link";
import { InvoiceSheet } from "@/components/invoice-sheet";
import { PrintButton } from "@/components/print-button";
import { can, pageWorkspace } from "@/lib/dal";
import { todayIn } from "@/lib/dates";
import { vatIncluded } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Repair invoice" };

async function RepairInvoice({ params }: PageProps<"/w/[slug]/repairs/[id]/invoice">) {
  const { slug, id } = await params;
  const { business } = await pageWorkspace(slug, can.office);
  const supabase = await createClient();
  const [{ data: r }, { data: b }] = await Promise.all([
    supabase.from("repair_summaries")
      .select("*, customers(full_name, phone, email, address_line, city, state)").eq("id", id).eq("business_id", business.id).maybeSingle(),
    supabase.from("businesses").select("logo_path, payment_details, tax_id").eq("id", business.id).single(),
  ]);
  if (!r) notFound();
  // The rate on the day the books post it: when it was collected, or the day it came in until then.
  const { data: rate, error: vatError } = await supabase.rpc("invoice_vat_rate", {
    p_business_id: business.id, p_date: r.collected_at ? todayIn(business.timezone, new Date(r.collected_at)) : r.received_on!,
  });
  if (vatError) throw new Error("Couldn't work out the VAT for this invoice.");
  const vatRate = Number(rate ?? 0);
  const charge = r.charge_minor ?? 0;
  const balance = Math.max(r.balance_minor ?? 0, 0);
  const cancelled = r.status === "cancelled";

  return (
    <div className="mx-auto max-w-3xl">
      <div className="print:hidden">
        <BackLink href={`/w/${slug}/repairs/${id}`}>{r.number}</BackLink>
        <div className="mb-6 flex flex-wrap gap-2"><PrintButton /></div>
      </div>
      <InvoiceSheet
        slug={slug} title="Invoice" number={r.number!} status={cancelled ? "cancelled" : balance === 0 ? "paid" : "due"}
        businessName={business.name} logoPath={b?.logo_path} taxId={b?.tax_id} customer={r.customers}
        issuedOn={r.received_on!} readyBy={r.promised_date}
        lines={[{ id, description: `Repair: ${r.item}`, detail: r.problem, quantity: 1, unit_price_minor: charge }]}
        subtotal={charge} total={charge} vat={vatIncluded(charge, vatRate)} vatRate={vatRate} paid={r.net_paid_minor ?? 0} balance={balance}
        paymentDetails={!cancelled && balance > 0 ? b?.payment_details : null}
        closing={cancelled ? "This repair was cancelled." : "Thank you for trusting us with your repair."} currency={business.currency}
      />
    </div>
  );
}

export default function Page(props: PageProps<"/w/[slug]/repairs/[id]/invoice">) {
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-[var(--radius-card)] bg-ink/5" />}>
      <RepairInvoice {...props} />
    </Suspense>
  );
}
