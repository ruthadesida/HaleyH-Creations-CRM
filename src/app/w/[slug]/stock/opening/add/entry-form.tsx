"use client";

import { Check, Plus, Search, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Card } from "@/components/ui/bits";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { categoriesFor } from "@/lib/material-categories";
import { addEntry } from "../actions";

export type EntryItem = { id: string | null; code: string; name: string; kind: string; base_unit: string; colour: string | null; unpriced?: boolean };
type Unit = { code: string; name: string; dimension: string };

const KIND_LABEL: Record<string, string> = { raw_material: "Material", packaging: "Packaging", finished_good: "Product" };

export function EntryForm({ slug, items, units, locations, defaultLocation, initialItemId }: {
  slug: string;
  items: EntryItem[];
  units: Unit[];
  locations: { id: string; name: string }[];
  defaultLocation: string;
  initialItemId?: string;
}) {
  const [query, setQuery] = useState("");
  // Opened from an item's page ("Add the stock you have"): start with that item chosen.
  const [picked, setPicked] = useState<EntryItem | null>(() => items.find((i) => i.id && i.id === initialItemId) ?? null);
  const [creating, setCreating] = useState(false);
  const [newKind, setNewKind] = useState("raw_material");
  const [newBase, setNewBase] = useState("m");
  const [location, setLocation] = useState(defaultLocation);
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState(() => items.find((i) => i.id && i.id === initialItemId)?.base_unit ?? "");
  const [cost, setCost] = useState("");
  const [selling, setSelling] = useState("");
  const [category, setCategory] = useState("");
  const [colour, setColour] = useState("");
  const [pending, start] = useTransition();
  const searchRef = useRef<HTMLInputElement>(null);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return items.filter((i) => `${i.name} ${i.code} ${i.colour ?? ""}`.toLowerCase().includes(q)).slice(0, 8);
  }, [items, query]);

  const baseUnit = picked?.base_unit ?? (creating ? newBase : null);
  const dimension = units.find((u) => u.code === baseUnit)?.dimension;
  const unitChoices = dimension ? units.filter((u) => u.dimension === dimension) : [];
  const chosenUnit = unitChoices.some((u) => u.code === unit) ? unit : baseUnit ?? "";

  function pick(item: EntryItem) {
    setPicked(item);
    setCreating(false);
    setUnit(item.base_unit);
    setQuery("");
  }
  function startNew() {
    setCreating(true);
    setPicked(null);
    setUnit(newBase);
  }
  function clearItem() {
    setPicked(null);
    setCreating(false);
    setTimeout(() => searchRef.current?.focus(), 0);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!picked && !creating) return toast.error("Choose an item first.");
    if (creating && !query.trim()) return toast.error("Type the name of the new item.");
    if (creating && !category) return toast.error("Choose the category.");
    if (creating && !colour.trim()) return toast.error("Enter the colour.");
    if (!cost.trim()) return toast.error("Enter what one unit cost the business.");
    if (picked?.unpriced && !selling.trim()) return toast.error("Enter the selling price.");
    start(async () => {
      const r = await addEntry(slug, {
        ...(picked?.id
          ? { item_id: picked.id }
          : picked
            ? { code: picked.code, name: picked.name, kind: picked.kind as "raw_material" | "packaging", base_unit: picked.base_unit }
            : { name: query.trim(), kind: newKind as "raw_material" | "packaging", base_unit: newBase, category, colour }),
        location_id: location, quantity, unit: chosenUnit, cost, selling_price: picked?.unpriced ? selling : undefined,
      });
      if (!r.ok) return void toast.error(r.message);
      toast.success(r.message);
      setPicked(null); setCreating(false); setQuery(""); setQuantity(""); setCost(""); setSelling(""); setCategory(""); setColour("");
      setTimeout(() => searchRef.current?.focus(), 0);
    });
  }

  return (
    <Card className="mb-6 p-5">
      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        <h2 className="text-lg font-medium">Add an item</h2>

        {picked ? (
          <div className="flex items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3">
            <span className="min-w-0">
              <span className="block font-medium">{picked.name}</span>
              <span className="block text-sm text-muted">{picked.id ? picked.code : "New item in your list"} · counted in {picked.base_unit}</span>
            </span>
            <button type="button" onClick={clearItem} aria-label="Choose a different item"
              className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted active:bg-ink/5">
              <X aria-hidden className="size-5" />
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Field label={creating ? "Name of the new item" : "Item"} htmlFor="entry-search"
              hint={creating ? undefined : "Type part of the name, code, size or colour."}>
              <div className="relative">
                {!creating && <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted" />}
                <Input id="entry-search" ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off"
                  className={creating ? undefined : "pl-10"} placeholder={creating ? "e.g. Black thread, 5000 m cone" : "Search"} />
              </div>
            </Field>
            {!creating && matches.length > 0 && (
              <ul className="overflow-hidden rounded-[var(--radius-card)] border border-line" aria-label="Matching items">
                {matches.map((m) => (
                  <li key={m.id ?? `new-${m.code}`} className="border-b border-line last:border-b-0">
                    <button type="button" onClick={() => pick(m)}
                      className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2 text-left active:bg-ink/5">
                      <span className="min-w-0">
                        <span className="block truncate">{m.name}</span>
                        <span className="block text-sm text-muted">{m.id ? m.code : "New, in your list"} · {KIND_LABEL[m.kind] ?? m.kind}</span>
                      </span>
                      <Check aria-hidden className="size-4 shrink-0 text-muted" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!creating && query.trim() !== "" && matches.length === 0 && (
              <p className="text-sm text-muted">No item matches &ldquo;{query.trim()}&rdquo;.</p>
            )}
            {!creating && query.trim() !== "" && (
              <Button variant="secondary" onClick={startNew}><Plus aria-hidden /> Add &ldquo;{query.trim()}&rdquo; as a new material</Button>
            )}
            {!creating && (
              <p className="text-sm text-muted">
                A dress, shoe or bag that isn&rsquo;t listed? <Link href={`/w/${slug}/stock/products/new`} className="font-medium text-gold-ink underline underline-offset-4">Add the product first</Link>, then come back.
              </p>
            )}
            {creating && (
              <div className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Type" htmlFor="entry-kind">
                    <Select id="entry-kind" value={newKind} onChange={(e) => { setNewKind(e.target.value); setCategory(""); }}>
                      <option value="raw_material">Material (fabric, lining, thread, zips…)</option>
                      <option value="packaging">Packaging (bags, labels, boxes…)</option>
                    </Select>
                  </Field>
                  <Field label="Counted in" htmlFor="entry-base" hint="All stock of this item is kept in this unit.">
                    <Select id="entry-base" value={newBase} onChange={(e) => { setNewBase(e.target.value); setUnit(e.target.value); }}>
                      {units.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}
                    </Select>
                  </Field>
                  <Field label="Category" htmlFor="entry-category" hint={categoriesFor(newKind).find((c) => c.name === category)?.hint}>
                    <Select id="entry-category" value={category} onChange={(e) => setCategory(e.target.value)}>
                      <option value="">Choose a category</option>
                      {categoriesFor(newKind).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                    </Select>
                  </Field>
                  <Field label="Colour" htmlFor="entry-colour" hint="“Assorted” or “Clear” if it has no single colour.">
                    <Input id="entry-colour" value={colour} onChange={(e) => setColour(e.target.value)} placeholder="e.g. Navy" />
                  </Field>
                </div>
                <button type="button" onClick={() => setCreating(false)} className="min-h-11 self-start text-sm font-medium text-gold-ink underline underline-offset-4">
                  Search the list instead
                </button>
              </div>
            )}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="How many" htmlFor="entry-qty">
            <Input id="entry-qty" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="e.g. 12" />
          </Field>
          <Field label="Unit" htmlFor="entry-unit">
            <Select id="entry-unit" value={chosenUnit} onChange={(e) => setUnit(e.target.value)} disabled={!baseUnit}>
              {!baseUnit && <option value="">Choose the item first</option>}
              {unitChoices.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Where is it?" htmlFor="entry-location">
          <Select id="entry-location" value={location} onChange={(e) => setLocation(e.target.value)}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </Field>
        <Field label={`Cost per ${chosenUnit || "unit"} (₦)`} htmlFor="entry-cost" hint="What one unit cost the business.">
          <Input id="entry-cost" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="e.g. 2500" />
        </Field>
        {picked?.unpriced && (
          <Field label="Selling price each (₦)" htmlFor="entry-selling" hint={`${picked.name} has no selling price yet. An owner can change it later.`}>
            <Input id="entry-selling" inputMode="decimal" value={selling} onChange={(e) => setSelling(e.target.value)} placeholder="e.g. 45000" />
          </Field>
        )}
        <Button type="submit" size="lg" block disabled={pending}>{pending ? "Adding…" : "Add to my list"}</Button>
      </form>
    </Card>
  );
}
