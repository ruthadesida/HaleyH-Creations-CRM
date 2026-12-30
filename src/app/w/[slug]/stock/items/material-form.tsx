"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FormError, Input, Select, Textarea } from "@/components/ui/field";
import type { ActionState } from "@/lib/action-state";
import { usualUnit } from "@/lib/count-hint";
import { categoriesFor, categoryPrefix, MATERIAL_CATEGORY_NAMES } from "@/lib/material-categories";

type Option = { id: string; name: string };
type Unit = { code: string; name: string; dimension: string };

export function MaterialForm({ action, defaults = {}, units, suppliers, locations, editing, submitLabel }: {
  action: (p: ActionState, fd: FormData) => Promise<ActionState>;
  defaults?: Record<string, string | number | null | undefined>;
  units: Unit[];
  suppliers: Option[];
  locations: Option[];
  editing?: boolean;
  submitLabel: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const v = (k: string) => state.values?.[k] ?? (defaults[k] === null || defaults[k] === undefined ? "" : String(defaults[k]));
  const err = (k: string) => state.fieldErrors?.[k];
  const inv = (k: string) => (err(k) ? { "aria-invalid": true as const } : {});
  const [kind, setKind] = useState(v("kind") || "raw_material");
  const [category, setCategory] = useState(v("category"));
  // Until someone picks a unit, it follows the category: cloth by the yard, zips and threads by the piece.
  const [chosenUnit, setBaseUnit] = useState(v("base_unit"));
  const baseUnit = chosenUnit || usualUnit(category);
  const choices = categoriesFor(kind);
  // An older item may have a category from before the list: keep showing it until it is changed.
  const legacy = category && !MATERIAL_CATEGORY_NAMES.includes(category) ? category : null;

  return (
    <form action={formAction} className="flex flex-col gap-6" noValidate>
      <FormError message={state.message} />
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Type" htmlFor="kind">
          <Select id="kind" name="kind" value={kind} disabled={editing}
            onChange={(e) => { setKind(e.target.value); if (!categoriesFor(e.target.value).some((c) => c.name === category)) setCategory(""); }}>
            <option value="raw_material">Raw material (fabric, leather, zips, soles…)</option>
            <option value="packaging">Packaging &amp; consumables (bags, labels, boxes…)</option>
          </Select>
          {editing && <input type="hidden" name="kind" value={v("kind")} />}
        </Field>
        <Field label="Category" htmlFor="category" error={err("category")}
          hint={choices.find((c) => c.name === category)?.hint ?? "Zips go under Zips & fasteners; lining under Linings & interfacing."}>
          <Select id="category" name="category" value={category} onChange={(e) => setCategory(e.target.value)} {...inv("category")}>
            <option value="">Choose a category</option>
            {legacy && <option value={legacy}>{legacy} (old category: choose a new one)</option>}
            {choices.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </Select>
        </Field>
      </div>
      <Field label="Name" htmlFor="name" error={err("name")}>
        <Input id="name" name="name" defaultValue={v("name")} placeholder="e.g. Blue Ankara print, 6 yd" {...inv("name")} />
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Colour" htmlFor="colour" error={err("colour")} hint="Write “Assorted” or “Clear” if it has no single colour.">
          <Input id="colour" name="colour" defaultValue={v("colour")} placeholder="e.g. Navy" {...inv("colour")} />
        </Field>
        {editing ? (
          <Field label="Code" htmlFor="code" error={err("code")} hint="Used in imports and on labels.">
            <Input id="code" name="code" defaultValue={v("code")} autoCapitalize="characters" {...inv("code")} />
          </Field>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="font-medium">Code</p>
            <p className="text-muted">Made for you when you save, from the category: <span className="tabular font-medium text-ink">{categoryPrefix(category)}-001</span>, <span className="tabular font-medium text-ink">{categoryPrefix(category)}-002</span> and so on.</p>
          </div>
        )}
      </div>
      <fieldset className="flex flex-col gap-5 rounded-[var(--radius-card)] border border-line bg-surface p-4">
        <legend className="px-1 font-medium">Units</legend>
        <Field label="Counted in (base unit)" htmlFor="base_unit" error={err("base_unit")}
          hint={editing ? "The base unit can't change once an item exists, so quantities stay consistent." : "How you count it: yards, pieces, rolls, packs… Every quantity and the price use this unit."}>
          <Select id="base_unit" name="base_unit" value={baseUnit} onChange={(e) => setBaseUnit(e.target.value)} disabled={editing}>
            {units.map((u) => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}
          </Select>
          {editing && <input type="hidden" name="base_unit" value={v("base_unit")} />}
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Pack it comes in" htmlFor="purchase_unit" optional hint="Only if you buy it in packs, like a roll, box or cone. Not how many you have.">
            <Input id="purchase_unit" name="purchase_unit" defaultValue={v("purchase_unit")} placeholder="e.g. roll" />
          </Field>
          <Field label={`${baseUnit} in one pack`} htmlFor="purchase_factor" error={err("purchase_factor")} optional>
            <Input id="purchase_factor" name="purchase_factor" inputMode="decimal" defaultValue={v("purchase_factor")} placeholder="e.g. 50" {...inv("purchase_factor")} />
          </Field>
        </div>
      </fieldset>

      {!editing && (
        <fieldset className="flex flex-col gap-5 rounded-[var(--radius-card)] border border-line bg-surface p-4">
          <legend className="px-1 font-medium">How many you have now</legend>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label={`How many ${baseUnit} do you have?`} htmlFor="opening_qty" error={err("opening_qty")}
              hint="Type 0 if you have none yet. It shows as stock once an owner approves your list.">
              <Input id="opening_qty" name="opening_qty" inputMode="decimal" defaultValue={v("opening_qty")} placeholder="e.g. 25" {...inv("opening_qty")} />
            </Field>
            <Field label="Where is it kept?" htmlFor="opening_location" error={err("opening_location")}>
              <Select id="opening_location" name="opening_location" defaultValue={v("opening_location") || locations[0]?.id} {...inv("opening_location")}>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </Field>
          </div>
        </fieldset>
      )}

      <Field label={`Price per ${baseUnit} (₦)`} htmlFor="price" error={err("price")}
        hint={editing ? "What you pay for one unit. Leave blank to keep the current price." : "What you pay for one unit. Used to cost production until stock is received at a real cost."}>
        <Input id="price" name="price" inputMode="decimal" defaultValue={v("price")} placeholder="e.g. 1500" {...inv("price")} />
      </Field>
      <Field label="Specifications" htmlFor="specs" optional>
        <Textarea id="specs" name="specs" rows={2} defaultValue={v("specs")} placeholder="Width, weight, finish, size… (not how many you have)" />
      </Field>

      <div className="grid gap-5 sm:grid-cols-3">
        <Field label="Usual supplier" htmlFor="default_supplier_id" optional>
          <Select id="default_supplier_id" name="default_supplier_id" defaultValue={v("default_supplier_id")}>
            <option value="">None</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Usual location" htmlFor="default_location_id" optional>
          <Select id="default_location_id" name="default_location_id" defaultValue={v("default_location_id")}>
            <option value="">None</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </Field>
        <Field label="Reorder at" htmlFor="reorder_level" error={err("reorder_level")} optional hint="In base units">
          <Input id="reorder_level" name="reorder_level" inputMode="decimal" defaultValue={v("reorder_level")} {...inv("reorder_level")} />
        </Field>
      </div>

      <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] z-10 lg:static">
        <Button type="submit" size="lg" block disabled={pending}>{pending ? "Saving…" : submitLabel}</Button>
      </div>
    </form>
  );
}
