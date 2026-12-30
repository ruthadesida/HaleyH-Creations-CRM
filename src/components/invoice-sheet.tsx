import { Money } from "@/components/ui/bits";
import { Wordmark } from "@/components/wordmark";
import { formatDate } from "@/lib/dates";

export type InvoiceState = "cancelled" | "quote" | "paid" | "due";
const STATE: Record<InvoiceState, { label: string; cls: string }> = {
  cancelled: { label: "Cancelled", cls: "border-danger/40 text-danger" },
  quote: { label: "Not a bill", cls: "border-line text-muted" },
  paid: { label: "Paid in full", cls: "border-success/40 text-success" },
  due: { label: "Payment due", cls: "border-ink/30 text-ink" },
};

/** The printed page for an order or a repair. Print rules (A4) are in globals.css. */
export function InvoiceSheet({
  slug, title, number, status, businessName, logoPath, taxId, customer, issuedLabel = "Issued", issuedOn, readyBy, lines,
  subtotal, discount = 0, delivery = 0, total, vat, vatRate, paid, balance, paymentDetails, closing, footnote, currency: cur,
}: {
  slug: string; title: string; number: string; status: InvoiceState;
  businessName: string; logoPath?: string | null; taxId?: string | null;
  customer: { full_name: string; phone: string | null; email: string | null; address_line: string | null; city: string | null; state: string | null } | null;
  issuedLabel?: string; issuedOn: string; readyBy?: string | null;
  lines: { id: string; description: string; detail?: string | null; quantity: number; unit_price_minor: number }[];
  subtotal: number; discount?: number; delivery?: number; total: number; vat: number; vatRate: number;
  /** null on a quotation: nothing is asked for yet. */
  paid: number | null; balance: number | null;
  /** Pass only when the customer should pay. */
  paymentDetails?: string | null;
  closing: string; footnote?: string; currency: string;
}) {
  const state = STATE[status];
  const label = "text-[0.7rem] font-medium uppercase tracking-[0.14em] text-muted";
  const address = [customer?.address_line, customer?.city, customer?.state].filter(Boolean).join(", ");
  return (
    <article className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-white text-ink shadow-[0_1px_2px_rgb(0_0_0/0.04),0_12px_32px_-12px_rgb(0_0_0/0.12)] print:rounded-none print:border-0 print:shadow-none">
      <div className="px-5 pt-8 pb-6 sm:px-12 sm:pt-12 print:px-0 print:pt-0">
        <header className="flex flex-col gap-8 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            {logoPath
              // eslint-disable-next-line @next/next/no-img-element -- private file served by our own route
              ? <img src={`/w/${slug}/logo?v=${encodeURIComponent(logoPath.split("/").pop()!)}`} alt={businessName} className="h-16 w-auto max-w-[15rem] object-contain object-left sm:h-20 sm:max-w-[18rem]" />
              : <Wordmark name={businessName} className="block text-2xl [overflow-wrap:anywhere]" />}
            {taxId && <p className="mt-3 text-sm text-muted [overflow-wrap:anywhere]">TIN {taxId}</p>}
          </div>
          <div className="sm:text-right">
            <h1 className="font-display text-4xl leading-none font-medium tracking-[-0.02em] sm:text-5xl">{title}</h1>
            <p className="mt-2 font-medium tracking-[0.08em] whitespace-nowrap tabular">{number}</p>
            <span className={`mt-3 inline-block rounded-full border px-3 py-1 text-xs font-medium tracking-wide ${state.cls}`}>{state.label}</span>
          </div>
        </header>

        <section className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className={label}>Billed to</p>
            <p className="mt-2 font-medium">{customer?.full_name}</p>
            {customer?.phone && <p className="text-sm text-muted">{customer.phone}</p>}
            {customer?.email && <p className="text-sm text-muted">{customer.email}</p>}
            {address && <p className="text-sm text-muted">{address}</p>}
          </div>
          <div>
            <p className={label}>{issuedLabel}</p>
            <p className="mt-2">{formatDate(issuedOn)}</p>
          </div>
          {readyBy && (
            <div>
              <p className={label}>Ready by</p>
              <p className="mt-2">{formatDate(readyBy)}</p>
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
            {lines.map((i) => (
              <tr key={i.id} className="border-b border-line align-top print:break-inside-avoid">
                <td className="py-4 pr-2 [overflow-wrap:anywhere]">
                  <span className="block">{i.description}</span>
                  {i.detail && <span className="mt-0.5 block text-sm whitespace-pre-line text-muted">{i.detail}</span>}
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
            <div className="flex justify-between gap-4"><dt className="text-muted">Subtotal</dt><dd className="tabular"><Money minor={subtotal} currency={cur} /></dd></div>
            {discount > 0 && <div className="flex justify-between gap-4"><dt className="text-muted">Discount</dt><dd className="tabular">−<Money minor={discount} currency={cur} /></dd></div>}
            {delivery > 0 && <div className="flex justify-between gap-4"><dt className="text-muted">Delivery</dt><dd className="tabular"><Money minor={delivery} currency={cur} /></dd></div>}
            <div className="flex justify-between gap-4 border-t border-line pt-2.5 font-medium"><dt>Total</dt><dd className="tabular"><Money minor={total} currency={cur} /></dd></div>
            {vat > 0 && <div className="flex justify-between gap-4 text-sm"><dt className="text-muted">Includes VAT at {vatRate}%</dt><dd className="tabular"><Money minor={vat} currency={cur} /></dd></div>}
            {paid !== null && <div className="flex justify-between gap-4"><dt className="text-muted">Paid</dt><dd className="tabular"><Money minor={paid} currency={cur} /></dd></div>}
            {balance !== null && (
              <div className="mt-2 flex items-baseline justify-between gap-4 rounded-[var(--radius-card)] bg-ink px-4 py-3.5 text-ivory [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
                <dt className="text-sm font-medium uppercase tracking-[0.12em]">Balance due</dt>
                <dd className="font-display text-2xl tabular sm:text-3xl"><Money minor={balance} currency={cur} /></dd>
              </div>
            )}
          </dl>
        </div>
      </div>

      {paymentDetails && (
        <section className="mx-5 mb-6 grid gap-4 rounded-[var(--radius-card)] border border-line bg-ivory p-5 sm:mx-12 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end print:mx-0 print:break-inside-avoid print:[print-color-adjust:exact]">
          <div className="min-w-0">
            <h2 className={label}>How to pay</h2>
            <p className="mt-2 whitespace-pre-line text-lg leading-snug font-medium [overflow-wrap:anywhere]">{paymentDetails}</p>
          </div>
          <div className="sm:text-right">
            <p className={label}>Payment reference</p>
            <p className="mt-1 font-medium tabular">{number}</p>
          </div>
        </section>
      )}

      <footer className="border-t border-line px-5 py-6 sm:px-12 print:px-0">
        <p className="font-display text-xl">{closing}</p>
        <p className="mt-1 text-sm text-muted">{footnote ?? `${businessName} · ${number}`}</p>
      </footer>
    </article>
  );
}
