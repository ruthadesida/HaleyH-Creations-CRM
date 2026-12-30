import type { Metadata } from "next";
import { Suspense } from "react";
import { BackLink } from "@/components/back-link";
import { EmptyState, PageHeader } from "@/components/ui/bits";
import { ButtonLink } from "@/components/ui/button";
import { countHint, usualUnit } from "@/lib/count-hint";
import { can, pageWorkspace } from "@/lib/dal";
import { getLocations } from "@/lib/stock";
import { createClient } from "@/lib/supabase/server";
import { QuickCount } from "./quick-count";

export const metadata: Metadata = { title: "Enter quantities" };

async function Quick({ params }: PageProps<"/w/[slug]/stock/opening/quick">) {
  const { slug } = await params;
  const { business, role } = await pageWorkspace(slug, can.production);
  const supabase = await createClient();
  const [{ data: items, error }, { data: units }, locations] = await Promise.all([
    supabase.rpc("materials_to_count", { p_business_id: business.id }),
    supabase.from("units").select("code, name, dimension").order("name"),
    getLocations(business.id),
  ]);
  if (error) throw new Error("Couldn't load the materials.");
  if (!items?.length) {
    return (
      <EmptyState title="Every material has a quantity"
        action={<ButtonLink href={`/w/${slug}/stock?kind=raw_material`} variant="secondary">See stock</ButtonLink>}>
        To correct a quantity later, use Counts &amp; write-offs.
      </EmptyState>
    );
  }
  const places = locations.filter((l) => !l.archived_at && l.kind !== "quarantine" && l.kind !== "external_maker")
    .sort((a, b) => Number(b.kind === "store") - Number(a.kind === "store"));
  return (
    <QuickCount slug={slug} isOwner={can.own(role)} units={units ?? []} locations={places.map((l) => ({ id: l.id, name: l.name }))}
      items={items.map((i) => {
        const hint = countHint(i.specs);
        const usual = usualUnit(i.category);
        // A bare number for something sold by the yard could mean yards or rolls: the person chooses.
        const unit = !i.can_change_unit ? i.base_unit : hint?.unit ?? (hint && usual === "yd" ? "" : i.base_unit === "m" ? usual : i.base_unit);
        return {
          id: i.id, code: i.code, name: i.name, colour: i.colour, note: i.specs, baseUnit: i.base_unit,
          hasPrice: i.has_price, canChangeUnit: i.can_change_unit, qty: hint?.qty ?? "", unit, suggested: Boolean(hint),
        };
      })} />
  );
}

export default function Page(props: PageProps<"/w/[slug]/stock/opening/quick">) {
  return (
    <div className="mx-auto max-w-3xl">
      <BackLink href="../../stock?kind=raw_material">Stock</BackLink>
      <PageHeader title="Enter quantities" description="Type how many of each material you have, all on one page." />
      <Suspense fallback={<div className="h-96 animate-pulse rounded-[var(--radius-card)] bg-ink/5" />}>
        <Quick {...props} />
      </Suspense>
    </div>
  );
}
