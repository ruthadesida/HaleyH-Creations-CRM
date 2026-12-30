import { ChevronRight, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { SearchBar } from "@/components/search-bar";
import { Card, EmptyState, Money, PageHeader } from "@/components/ui/bits";
import { ButtonLink } from "@/components/ui/button";
import { can, pageWorkspace } from "@/lib/dal";
import { CATEGORY_LABEL } from "@/lib/labels";
import { cleanSearch } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Products" };

async function Products({ params, searchParams }: PageProps<"/w/[slug]/stock/products">) {
  const { slug } = await params;
  const sp = await searchParams;
  const { business, role } = await pageWorkspace(slug, (r) => can.office(r) || can.production(r));
  const q = cleanSearch(sp.q);
  const archived = sp.archived === "1";
  const supabase = await createClient();
  let query = supabase.from("products")
    .select("id, name, category, base_price_minor, product_variants(id, price_minor, archived_at)")
    .eq("business_id", business.id).order("name").limit(300);
  query = archived ? query.not("archived_at", "is", null) : query.is("archived_at", null);
  if (q) query = query.ilike("name", `*${q}*`);
  const { data: products } = await query;

  if ((products ?? []).length === 0 && !q && !archived) {
    return (
      <EmptyState title="No products yet"
        action={can.countStock(role) && <ButtonLink href={`/w/${slug}/stock/products/new`} variant="gold"><Plus aria-hidden /> Add the first product</ButtonLink>}>
        Products are what you sell. Each size and colour becomes a variant with its own stock.
      </EmptyState>
    );
  }
  return (
    <>
      <SearchBar placeholder="Search products" className="mb-5" />
      {archived && <p className="mb-3 text-muted">{(products ?? []).length ? "Archived products. Open one to restore it." : "No archived products."}</p>}
      <Card>
        <ul>
          {(products ?? []).map((p) => {
            const live = p.product_variants.filter((v) => archived || !v.archived_at);
            const prices = live.map((v) => v.price_minor ?? p.base_price_minor);
            const priced = [...prices, p.base_price_minor].filter((x) => x > 0);
            const min = priced.length ? Math.min(...priced) : 0, max = priced.length ? Math.max(...priced) : 0;
            return (
              <li key={p.id} className="border-b border-line last:border-b-0">
                <Link href={`/w/${slug}/stock/products/${p.id}`} className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 hover:bg-ink/[0.03] active:bg-ink/5 sm:px-5">
                  <span className="min-w-0">
                    <span className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{p.name}</span>
                    <span className="text-sm text-muted">{CATEGORY_LABEL[p.category]} · {live.length} variant{live.length === 1 ? "" : "s"}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    {/* Selling prices are for the office and owners, not production. */}
                    {can.office(role) && <span className="text-right text-sm">
                      {max === 0 ? <span className="text-muted">No price</span>
                        : <><Money minor={min} currency={business.currency} />{max !== min && <> – <Money minor={max} currency={business.currency} /></>}</>}
                    </span>}
                    <ChevronRight aria-hidden className="size-4 text-muted" />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
      <Link href={`/w/${slug}/stock/products${archived ? "" : "?archived=1"}`} className="mt-4 inline-flex min-h-11 items-center text-sm text-gold-ink underline underline-offset-4">
        {archived ? "Back to current products" : "Archived products"}
      </Link>
    </>
  );
}

async function Actions({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { role } = await pageWorkspace(slug, (r) => can.office(r) || can.production(r));
  return can.countStock(role) ? <ButtonLink href={`/w/${slug}/stock/products/new`} variant="gold"><Plus aria-hidden /> New product</ButtonLink> : null;
}

export default function Page(props: PageProps<"/w/[slug]/stock/products">) {
  return (
    <>
      <PageHeader title="Products" actions={<Suspense><Actions params={props.params} /></Suspense>} />
      <Suspense fallback={<div className="h-72 animate-pulse rounded-[var(--radius-card)] bg-ink/5" />}>
        <Products {...props} />
      </Suspense>
    </>
  );
}
