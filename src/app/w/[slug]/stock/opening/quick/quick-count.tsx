"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Card, Chip } from "@/components/ui/bits";
import { Button } from "@/components/ui/button";
import { Field, FormError, Input, Select } from "@/components/ui/field";
import { readQty } from "@/lib/count-hint";
import { saveCounts } from "../actions";

type Row = {
  id: string; code: string; name: string; colour: string | null; note: string | null; baseUnit: string;
  hasPrice: boolean; canChangeUnit: boolean; qty: string; unit: string; suggested: boolean;
};
const MAX = 100;
const filled = (r: Row) => (readQty(r.qty) ?? 0) > 0;

export function QuickCount({ slug, isOwner, unsent, items, units, locations }: {
  slug: string; isOwner: boolean; unsent: number; items: Row[]; units: { code: string; name: string; dimension: string }[]; locations: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [rows, setRows] = useState(items);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [place, setPlace] = useState(locations[0]?.id ?? "");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const set = (id: string, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const ready = rows.filter(filled);
  const suggested = items.some((i) => i.suggested);
  const unitName = new Map(units.map((u) => [u.code, u.name]));
  const dimension = new Map(units.map((u) => [u.code, u.dimension]));

  const save = () => {
    setError(undefined);
    const wrong = rows.find((r) => Number.isNaN(readQty(r.qty)));
    if (wrong) {
      setError(`“${wrong.qty}” isn't a number. Type only how many ${wrong.name} (${wrong.code}), and choose the unit beside it.`);
      document.getElementById(`qty-${wrong.id}`)?.focus();
      return;
    }
    const noUnit = ready.find((r) => !r.unit);
    if (noUnit) {
      setError(`Choose the unit for ${noUnit.name} (${noUnit.code}).`);
      document.getElementById(`unit-${noUnit.id}`)?.focus();
      return;
    }
    const noPrice = ready.find((r) => !r.hasPrice && !prices[r.id]?.trim());
    if (noPrice) {
      setError(`Enter what one ${noPrice.unit} of ${noPrice.name} (${noPrice.code}) costs.`);
      document.getElementById(`price-${noPrice.id}`)?.focus();
      return;
    }
    start(async () => {
      const r = await saveCounts(slug, {
        location_id: place,
        lines: ready.slice(0, MAX).map((x) => ({ item_id: x.id, quantity: x.qty, unit: x.unit, price: prices[x.id] ?? "" })),
      });
      if (!r.ok) {
        setError(r.message);
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      router.push(`/w/${slug}/stock/opening/${r.batchId}`);
    });
  };

  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
      {suggested && (
        <p className="rounded-[var(--radius-card)] border border-gold/40 bg-gold/10 p-4">
          Some quantities were typed under Specifications when the item was added. They are filled in for you below and marked{" "}
          <strong>From your note</strong>. Check each one, and clear any that isn&rsquo;t how many you have.
        </p>
      )}
      <Field label="Where are they kept?" htmlFor="place">
        <Select id="place" value={place} onChange={(e) => setPlace(e.target.value)}>
          {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </Select>
      </Field>
      <Card>
        <ul>
          {rows.map((r) => {
            const choices = units.filter((u) => r.canChangeUnit || u.dimension === dimension.get(r.baseUnit));
            return (
              <li key={r.id} className="flex flex-col gap-3 border-b border-line px-4 py-4 last:border-b-0 sm:flex-row sm:items-center sm:px-5">
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <p className="font-medium">{r.name}{r.colour && <span className="font-normal text-muted"> · {r.colour}</span>}</p>
                  <p className="text-sm text-muted">{r.code}{r.note && <> · note: “{r.note}”</>}</p>
                  {r.suggested && <Chip tone="gold" className="mt-1.5">From your note</Chip>}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:w-72 sm:shrink-0">
                  <Input id={`qty-${r.id}`} aria-invalid={Number.isNaN(readQty(r.qty)) || undefined} aria-label={`How many ${r.name} ${r.code}`} inputMode="decimal" placeholder="How many" value={r.qty}
                    onChange={(e) => set(r.id, { qty: e.target.value })} />
                  <Select id={`unit-${r.id}`} aria-label={`Unit for ${r.name} ${r.code}`} value={r.unit} onChange={(e) => set(r.id, { unit: e.target.value })}>
                    <option value="">Unit</option>
                    {choices.map((u) => <option key={u.code} value={u.code}>{u.name}</option>)}
                  </Select>
                  {filled(r) && r.hasPrice && r.unit && r.unit !== r.baseUnit && r.canChangeUnit && (
                    <p className="col-span-2 text-sm text-muted">
                      The price saved for one {unitName.get(r.baseUnit)} will be used for one {unitName.get(r.unit)}. Type a price below if that&rsquo;s wrong.
                    </p>
                  )}
                  {filled(r) && (!r.hasPrice || (r.unit !== r.baseUnit && r.canChangeUnit)) && (
                    <Input id={`price-${r.id}`} className="col-span-2" aria-label={`Price of one ${r.unit || "unit"} of ${r.name} ${r.code}`} inputMode="decimal"
                      placeholder={`₦ for one ${unitName.get(r.unit) ?? "unit"}${r.hasPrice ? " (optional)" : ""}`} value={prices[r.id] ?? ""} onChange={(e) => setPrices((p) => ({ ...p, [r.id]: e.target.value }))} />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
      <p className="text-sm text-muted">
        Leave a quantity empty if you have none of it, or to count it later.{unsent > 0 && <> You also have {unsent} counted {unsent === 1 ? "item" : "items"} on a list you haven&rsquo;t sent; saving here sends {unsent === 1 ? "it" : "them"} too.</>}
      </p>
      <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] z-10 flex flex-col gap-2 lg:bottom-4">
        <FormError message={error} />
        <Button type="submit" size="lg" block disabled={pending || ready.length === 0 && !rows.some((r) => Number.isNaN(readQty(r.qty)))}>
          {pending ? "Saving…" : ready.length === 0 ? "Enter a quantity to save" : ready.length > MAX ? `Save the first ${MAX} of ${ready.length}`
            : `Save ${ready.length} ${ready.length === 1 ? "quantity" : "quantities"}${isOwner ? "" : " and send for approval"}`}
        </Button>
      </div>
    </form>
  );
}
