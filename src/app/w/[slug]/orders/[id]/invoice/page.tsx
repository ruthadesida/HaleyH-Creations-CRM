import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BackLink } from "@/components/back-link";
import { Money } from "@/components/ui/bits";
import { Wordmark } from "@/components/wordmark";
import { can, pageWorkspace } from "@/lib/dal";
import { formatDate } from "@/lib/dates";
import { vatIncluded } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { PrintButton } from "./print-button";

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
  const cur = business.currency;
  const c = o.customers;
  const quote = !o.confirmed_at;

  const cancelled = o.status === "cancelled";
  const title = quote ? "Quotation" : "Invoice";
  const state = cancelled ? { label: "Cancelled", cls: "border-danger/40 text-danger" }
    : quote ? { label: "Not a bill", cls: "border-line text-muted" }
    : balance === 0 ? { label: "Paid in full", cls: "border-success/40 text-success" }
    : { label: "Payment due", cls: "border-ink/30 text-ink" };
  const label = "text-[0.7rem] font-medium uppercase tracking-[0.14em] text-muted";
  const address = [c?.address_line, c?.city, c?.state].filter(Boolean).join(", ");

  return (
    <div className="mx-auto max-w-3xl">
      <div className="print:hidden">
        <BackLink href={`/w/${slug}/orders/${id}`}>{o.order_number}</BackLink>
        <div className="mb-6 flex flex-wrap gap-2"><PrintButton /></div>
      </div>
      <article className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-white text-ink shadow-[0_1px_2px_rgb(0_0_0/0.04),0_12px_32px_-12px_rgb(0_0_0/0.12)] print:rounded-none print:border-0 print:shadow-none">
        <div className="px-5 pt-8 pb-6 sm:px-12 sm:pt-12 print:px-0 print:pt-0">
          <header className="flex flex-col gap-8 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              {b?.logo_path
                // eslint-disable-next-line @next/next/no-img-element -- private file served by our own route
                ? <img src={`/w/${slug}/logo?v=${encodeURIComponent(b.logo_path.split("/").pop()!)}`} alt={business.name} className="h-16 w-auto max-w-[15rem] object-contain object-left sm:h-20 sm:max-w-[18rem]" />
                : <Wordmark name={business.name} className="block text-2xl [overflow-wrap:anywhere]" />}
              {b?.tax_id && <p className="mt-3 text-sm text-muted [overflow-wrap:anywhere]">TIN {b.tax_id}</p>}
            </div>
            <div className="sm:text-right">
              <h1 className="font-display text-4xl leading-none font-medium tracking-[-0.02em] sm:text-5xl">{title}</h1>
              <p className="mt-2 font-medium tracking-[0.08em] whitespace-nowrap tabular">{o.order_number}</p>
              <span className={`mt-3 inline-block rounded-full border px-3 py-1 text-xs font-medium tracking-wide ${state.cls}`}>{state.label}</span>
            </div>
          </header>

          <section className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p className={label}>Billed to</p>
              <p className="mt-2 font-medium">{c?.full_name}</p>
              {c?.phone && <p className="text-sm text-muted">{c.phone}</p>}
              {c?.email && <p className="text-sm text-muted">{c.email}</p>}
              {address && <p className="text-sm text-muted">{address}</p>}
            </div>
            <div>
              <p className={label}>{quote ? "Date" : "Issued"}</p>
              <p className="mt-2">{formatDate(o.order_date!)}</p>
            </div>
            {o.promised_date && (
              <div>
                <p className={label}>Ready by</p>
                <p className="mt-2">{formatDate(o.promised_date)}</p>
              </div>
            )}
          </section>

          <table className="mt-10 w-full text-left">
            <thead>
              <tr className="border-y border-ink/80">
                <th scope="col" className={`py-2.5 ${label}`}>Item</th>
                <th scope="col" className={`hidden py-2.5 pl-3 text-right sm:table-cell ${label}`}>Qty</th>
                <th scope="col" className={`hidden py-2.5 pl-3 text-right sm:table-cell ${label}`}>Price</th>
                <th scope="col" className={`py-2.5 pl-3 text-right ${label}`}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {(items ?? []).map((i) => (
                <tr key={i.id} className="border-b border-line align-top print:break-inside-avoid">
                  <td className="py-4 pr-2 [overflow-wrap:anywhere]">
                    <span className="block">{i.description}</span>
                    <span className="mt-0.5 block text-sm text-muted tabular sm:hidden">{i.quantity} × <Money minor={i.unit_price_minor} currency={cur} /></span>
                  </td>
                  <td className="hidden py-4 pl-3 text-right tabular sm:table-cell">{i.quantity}</td>
                  <td className="hidden py-4 pl-3 text-right tabular sm:table-cell"><Money minor={i.unit_price_minor} currency={cur} /></td>
                  <td className="py-4 pl-3 text-right font-medium tabular"><Money minor={i.quantity * i.unit_price_minor} currency={cur} /></td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="mt-6 flex justify-end print:break-inside-avoid">
            <dl className="flex w-full max-w-sm flex-col gap-2.5">
              <div className="flex justify-between gap-4"><dt className="text-muted">Subtotal</dt><dd className="tabular"><Money minor={o.subtotal_minor ?? 0} currency={cur} /></dd></div>
              {(o.discount_minor ?? 0) > 0 && <div className="flex justify-between gap-4"><dt className="text-muted">Discount</dt><dd className="tabular">−<Money minor={o.discount_minor ?? 0} currency={cur} /></dd></div>}
              {(o.delivery_fee_minor ?? 0) > 0 && <div className="flex justify-between gap-4"><dt className="text-muted">Delivery</dt><dd className="tabular"><Money minor={o.delivery_fee_minor ?? 0} currency={cur} /></dd></div>}
              <div className="flex justify-between gap-4 border-t border-line pt-2.5 font-medium"><dt>Total</dt><dd className="tabular"><Money minor={o.total_minor ?? 0} currency={cur} /></dd></div>
              {vat > 0 && <div className="flex justify-between gap-4 text-sm"><dt className="text-muted">Includes VAT at {vatRate}%</dt><dd className="tabular"><Money minor={vat} currency={cur} /></dd></div>}
              {!quote && <div className="flex justify-between gap-4"><dt className="text-muted">Paid</dt><dd className="tabular"><Money minor={o.net_paid_minor ?? 0} currency={cur} /></dd></div>}
              {!quote && (
                <div className="mt-2 flex items-baseline justify-between gap-4 rounded-[var(--radius-card)] bg-ink px-4 py-3.5 text-ivory [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
                  <dt className="text-sm font-medium uppercase tracking-[0.12em]">Balance due</dt>
                  <dd className="font-display text-2xl tabular sm:text-3xl"><Money minor={balance} currency={cur} /></dd>
                </div>
              )}
            </dl>
          </div>
        </div>

        {!quote && balance > 0 && b?.payment_details && !cancelled && (
          <section className="mx-5 mb-6 grid gap-4 rounded-[var(--radius-card)] border border-line bg-ivory p-5 sm:mx-12 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end print:mx-0 print:break-inside-avoid print:[print-color-adjust:exact]">
            <div className="min-w-0">
              <h2 className={label}>How to pay</h2>
              <p className="mt-2 whitespace-pre-line text-lg leading-snug font-medium [overflow-wrap:anywhere]">{b.payment_details}</p>
            </div>
            <div className="sm:text-right">
              <p className={label}>Payment reference</p>
              <p className="mt-1 font-medium tabular">{o.order_number}</p>
            </div>
          </section>
        )}

        <footer className="border-t border-line px-5 py-6 sm:px-12 print:px-0">
          <p className="font-display text-xl">{quote ? "We look forward to making this for you." : cancelled ? "This order was cancelled." : "Thank you for your order."}</p>
          <p className="mt-1 text-sm text-muted">{quote ? "This is a quotation, not a request for payment." : `${business.name} · ${o.order_number}`}</p>
        </footer>
      </article>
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
