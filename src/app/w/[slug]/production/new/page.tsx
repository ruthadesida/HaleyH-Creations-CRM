import type { Metadata } from "next";
import { Suspense } from "react";
import { BackLink } from "@/components/back-link";
import Link from "next/link";
import { Card, PageHeader } from "@/components/ui/bits";
import { can, pageWorkspace } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { JobForm } from "./job-form";

export const metadata: Metadata = { title: "New production job" };

async function NewJob({ params, searchParams }: PageProps<"/w/[slug]/production/new">) {
  const { slug } = await params;
  const sp = await searchParams;
  const { business } = await pageWorkspace(slug, can.production);
  const supabase = await createClient();
  const [{ data: products }, { data: variants }, { data: boms }, { data: makers }, { data: incoming }] = await Promise.all([
    supabase.from("products").select("id, name").eq("business_id", business.id).is("archived_at", null).order("name"),
    supabase.from("product_variants").select("id, product_id, size, colour, length, sku").eq("business_id", business.id).is("archived_at", null),
    supabase.from("boms").select("id, product_id, name, version, status").eq("business_id", business.id).neq("status", "archived"),
    supabase.from("makers").select("id, name, is_external").eq("business_id", business.id).is("archived_at", null).order("name"),
    supabase.from("production_jobs").select("id, number, notes, planned_qty, stock_items(name)").eq("business_id", business.id)
      .eq("kind", "order").eq("status", "planned").is("maker_id", null).order("due_date", { nullsFirst: false }).limit(20),
  ]);
  return (
    <>
    <Card className="mb-6 flex flex-col gap-2 p-4">
      <p className="font-medium">Making something a customer ordered?</p>
      <p className="text-sm text-muted">You don&rsquo;t need a new job: every made-to-order item arrives in Production as a job when its order is confirmed. Open it to choose the maker and the materials.</p>
      {(incoming ?? []).length > 0 && (
        <ul className="flex flex-col">
          {(incoming ?? []).map((j) => (
            <li key={j.id}>
              <Link href={`/w/${slug}/production/${j.id}`} className="inline-flex min-h-11 items-center gap-1 text-gold-ink underline underline-offset-4 [overflow-wrap:anywhere]">
                {j.number} · {Number(j.planned_qty)} × {j.stock_items?.name ?? "Item"}{j.notes && ` (${j.notes})`}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm text-muted">Use this form to make items for stock.</p>
    </Card>
    <JobForm slug={slug} products={products ?? []} makers={makers ?? []}
      defaultVariant={typeof sp.variant === "string" ? sp.variant : undefined}
      variants={(variants ?? []).map((v) => ({
        id: v.id, product_id: v.product_id,
        label: [v.size, v.colour, v.length].filter(Boolean).join(" / ") || v.sku || "Standard",
      }))}
      boms={(boms ?? []).map((b) => ({ id: b.id, product_id: b.product_id, status: b.status, label: `${b.name} · v${b.version}` }))} />
    </>
  );
}

export default function Page(props: PageProps<"/w/[slug]/production/new">) {
  return (
    <div className="mx-auto max-w-2xl">
      <BackLink href="../production">Production</BackLink>
      <PageHeader title="New production job" />
      <Suspense fallback={<div className="h-96 animate-pulse rounded-[var(--radius-card)] bg-ink/5" />}>
        <NewJob {...props} />
      </Suspense>
    </div>
  );
}
