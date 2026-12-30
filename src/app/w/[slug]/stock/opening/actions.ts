"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { MATERIAL_CATEGORY_NAMES } from "@/lib/material-categories";
import { friendlyDbError } from "@/lib/action-state";
import { authorize, can } from "@/lib/dal";
import { parseMoneyInput } from "@/lib/money";
import type { OpeningRow } from "@/lib/opening";
import { createClient } from "@/lib/supabase/server";
import { UNIT_CODES } from "@/lib/validation/stock";

const rowSchema = z.object({
  line: z.number().int().positive(),
  code: z.string().max(60).optional(),
  name: z.string().max(200).optional(),
  kind: z.string().max(30).optional(),
  base_unit: z.string().max(10).optional(),
  category: z.string().max(80).optional(),
  colour: z.string().max(60).optional(),
  location: z.string().max(80).optional(),
  quantity: z.string().max(30).optional(),
  unit: z.string().max(10).optional(),
  unit_cost: z.string().max(30).optional(),
});
const rowsSchema = z.array(rowSchema).min(1, "The file has no rows.").max(2000, "Import at most 2,000 rows at a time.");

export type PreviewLine = {
  line: number;
  code: string;
  name: string;
  location: string;
  quantity: string;
  unit: string;
  ok: boolean;
  message: string;
  createsItem: boolean;
  qtyBase: number | null;
  baseUnit: string | null;
};

/** Resolves location names and naira costs, then lets the database validate every line. */
async function toLines(businessId: string, rows: OpeningRow[]) {
  const supabase = await createClient();
  const { data: locations } = await supabase.from("locations").select("id, name")
    .eq("business_id", businessId).is("archived_at", null);
  const locByName = new Map((locations ?? []).map((l) => [l.name.trim().toLowerCase(), l.id]));
  const pre: Record<number, string> = {};
  const lines = rows.map((r) => {
    const loc = locByName.get((r.location ?? "").trim().toLowerCase());
    if (!loc) pre[r.line] = `Unknown location "${r.location ?? ""}". Use one of: ${(locations ?? []).map((l) => l.name).join(", ")}.`;
    // Blank cost = unknown (flagged on the item), never silently ₦0.
    const rawCost = (r.unit_cost ?? "").trim();
    const cost = rawCost === "" ? "" : parseMoneyInput(rawCost);
    if (cost === null) pre[r.line] ??= "Cost per unit must be a number in naira (e.g. 2500 or 2,500.50), or left blank if unknown.";
    const qty = (r.quantity ?? "").replace(/,/g, "");
    return {
      line: r.line,
      code: r.code ?? "",
      name: r.name ?? "",
      kind: (r.kind ?? "").trim().toLowerCase(),
      base_unit: (r.base_unit ?? "").trim().toLowerCase(),
      category: r.category ?? "",
      colour: r.colour ?? "",
      location_id: loc ?? "",
      quantity: qty,
      unit: (r.unit ?? "").trim().toLowerCase(),
      unit_cost: cost === null ? "" : String(cost),
    };
  });
  return { lines, pre, supabase };
}

export async function previewOpening(slug: string, rawRows: OpeningRow[]): Promise<{ ok: boolean; message?: string; lines?: PreviewLine[] }> {
  const { business } = await authorize(slug, can.production);
  const parsed = rowsSchema.safeParse(rawRows);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message };
  const rows = parsed.data as OpeningRow[];
  const { lines, pre, supabase } = await toLines(business.id, rows);
  // Lines with a problem found here are not sent; the database judges the rest (incl. duplicates).
  const sendable = lines.filter((l) => !pre[l.line] && /^\d+(\.\d{1,4})?$/.test(l.quantity));
  const { data, error } = sendable.length
    ? await supabase.rpc("validate_opening_lines", { p_business_id: business.id, p_lines: sendable })
    : { data: [], error: null };
  if (error) return { ok: false, message: friendlyDbError(error) };
  const byLine = new Map((data ?? []).map((d) => [d.line, d]));
  return {
    ok: true,
    lines: rows.map((r) => {
      const v = byLine.get(r.line);
      const qtyOk = /^\d+(\.\d{1,4})?$/.test((r.quantity ?? "").replace(/,/g, ""));
      const message = pre[r.line] ?? (!qtyOk ? "Quantity must be a number with up to 4 decimals." : v?.message ?? "Not checked");
      return {
        line: r.line, code: r.code ?? "", name: r.name ?? "", location: r.location ?? "", quantity: r.quantity ?? "",
        unit: r.unit ?? "", ok: !pre[r.line] && qtyOk && Boolean(v?.ok), message,
        createsItem: Boolean(v?.creates_item), qtyBase: v?.qty_base ?? null, baseUnit: v?.base_unit ?? null,
      };
    }),
  };
}

export async function saveOpening(slug: string, fileName: string, notes: string, rawRows: OpeningRow[]) {
  const { business } = await authorize(slug, can.production);
  const parsed = rowsSchema.safeParse(rawRows);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the file." };
  const { lines, pre, supabase } = await toLines(business.id, parsed.data as OpeningRow[]);
  if (Object.keys(pre).length) return { ok: false, message: "Some lines still have problems. Fix them and preview again." };
  const { data: id, error } = await supabase.rpc("save_opening_batch", {
    p_business_id: business.id, p_file_name: fileName.slice(0, 200), p_notes: notes.slice(0, 1000), p_lines: lines,
  });
  if (error || !id) return { ok: false, message: friendlyDbError(error) };
  redirect(`/w/${slug}/stock/opening/${id}?saved=1`);
}

const uuid = z.string().uuid();

export async function postOpening(slug: string, id: string, key: string) {
  await authorize(slug, can.own);
  if (!uuid.safeParse(id).success || !uuid.safeParse(key).success) return { ok: false, message: "Refresh the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("post_opening_batch", { p_batch_id: id, p_idempotency_key: key });
  if (error) return { ok: false, message: friendlyDbError(error) };
  refresh();
  return { ok: true, message: "Approved and posted. Opening stock is now on hand." };
}

export async function discardOpening(slug: string, id: string) {
  await authorize(slug, can.countStock);
  if (!uuid.safeParse(id).success) return { ok: false, message: "Refresh the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("discard_opening_batch", { p_batch_id: id });
  if (error) return { ok: false, message: friendlyDbError(error) };
  refresh();
  return { ok: true, message: "Discarded. Nothing was posted." };
}

export async function reverseOpening(slug: string, id: string, reason: string, key: string) {
  await authorize(slug, can.own);
  if (!uuid.safeParse(id).success || !uuid.safeParse(key).success) return { ok: false, message: "Refresh the page and try again." };
  if (reason.trim().length < 3) return { ok: false, message: "Give a reason for the reversal." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("reverse_opening_batch", { p_batch_id: id, p_reason: reason.trim(), p_idempotency_key: key });
  if (error) return { ok: false, message: friendlyDbError(error) };
  refresh();
  return { ok: true, message: "Batch reversed. You can import a corrected file." };
}

/* ------------------- Entering opening stock item by item ------------------- */

const entrySchema = z.object({
  item_id: z.string().uuid().optional(),
  // A new material (production and owners only; the database checks).
  code: z.string().trim().max(60).optional(),
  name: z.string().trim().max(200).optional(),
  kind: z.enum(["raw_material", "packaging"]).optional(),
  base_unit: z.string().trim().max(10).optional(),
  category: z.string().trim().max(80).optional(),
  colour: z.string().trim().max(60).optional(),
  location_id: z.string().uuid("Choose where it is."),
  quantity: z.string().trim().regex(/^\d+(\.\d{1,4})?$/, "Enter how many, like 12 or 2.5."),
  unit: z.string().trim().min(1, "Choose the unit.").max(10),
  cost: z.string().trim().max(30).optional(),
  selling_price: z.string().trim().max(30).optional(),
});
export type EntryInput = z.input<typeof entrySchema>;

export async function addEntry(slug: string, input: EntryInput): Promise<{ ok: boolean; message: string }> {
  const { business } = await authorize(slug, can.countStock);
  const parsed = entrySchema.safeParse({ ...input, quantity: String(input.quantity ?? "").replace(/,/g, "") });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the item." };
  const e = parsed.data;
  const cost = parseMoneyInput(e.cost ?? "");
  if (cost === null) return { ok: false, message: "Enter what one unit cost the business, like 2500." };
  const selling = e.selling_price ? parseMoneyInput(e.selling_price) : null;
  if (e.selling_price && !selling) return { ok: false, message: "Enter the selling price like 45000." };

  const supabase = await createClient();
  let line: Record<string, unknown>;
  if (e.item_id) {
    line = { item_id: e.item_id };
  } else {
    if (!e.name) return { ok: false, message: "Choose an item from the list, or type the name of a new one." };
    if (!e.kind || !e.base_unit) return { ok: false, message: "Choose the type and the unit it's counted in." };
    // A brand-new material (no code yet) needs its category and colour; one already on your list has them.
    if (!e.code && (!e.category || !MATERIAL_CATEGORY_NAMES.includes(e.category))) return { ok: false, message: "Choose the category." };
    if (!e.code && !e.colour) return { ok: false, message: "Enter the colour (or “Assorted” / “Clear”)." };
    let code = e.code;
    if (!code) {
      // The next numbered code for the category (LIN-004…), counting codes on open lists too.
      const { data, error: codeError } = await supabase.rpc("next_material_code", { p_business_id: business.id, p_category: e.category ?? "" });
      if (codeError || !data) return { ok: false, message: "Something went wrong. Please try again." };
      code = data;
    }
    line = { code, name: e.name, kind: e.kind, base_unit: e.base_unit, category: e.category ?? "", colour: e.colour ?? "" };
  }
  const { error } = await supabase.rpc("add_opening_entry", {
    p_business_id: business.id,
    p_line: { ...line, location_id: e.location_id, quantity: e.quantity, unit: e.unit, unit_cost: String(cost), ...(selling ? { selling_price: String(selling) } : {}) },
  });
  if (error) return { ok: false, message: friendlyDbError(error) };
  refresh();
  return { ok: true, message: "Added to your list." };
}

export async function removeEntry(slug: string, lineId: number): Promise<{ ok: boolean; message: string }> {
  await authorize(slug, can.countStock);
  if (!Number.isSafeInteger(lineId) || lineId <= 0) return { ok: false, message: "Refresh the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_opening_entry", { p_line_id: lineId });
  if (error) return { ok: false, message: friendlyDbError(error) };
  refresh();
  return { ok: true, message: "Removed from your list." };
}

export async function submitList(slug: string, id: string): Promise<{ ok: boolean; message: string }> {
  await authorize(slug, can.countStock);
  if (!uuid.safeParse(id).success) return { ok: false, message: "Refresh the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("submit_opening_batch", { p_batch_id: id });
  if (error) return { ok: false, message: friendlyDbError(error) };
  refresh();
  return { ok: true, message: "Sent. An owner will check and approve it." };
}

/** An owner sends a waiting list back to the person who entered it, so they can fix it. */
export async function returnList(slug: string, id: string): Promise<{ ok: boolean; message: string }> {
  await authorize(slug, can.own);
  if (!uuid.safeParse(id).success) return { ok: false, message: "Refresh the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("return_opening_batch", { p_batch_id: id });
  if (error) return { ok: false, message: friendlyDbError(error) };
  refresh();
  return { ok: true, message: "Sent back. They can fix it and send it again." };
}

/* ------------------- Many material quantities at once ------------------- */

const countsSchema = z.object({
  location_id: z.string().uuid("Choose where they are kept."),
  lines: z.array(z.object({
    item_id: z.string().uuid(),
    quantity: z.string().trim().transform((v) => v.replace(/,/g, "")).pipe(z.string().regex(/^\d{1,9}(\.\d{1,4})?$/, "Enter each quantity as a number, like 12 or 2.5.")),
    unit: z.enum(UNIT_CODES, { message: "Choose the unit for every item." }),
    price: z.string().trim().max(30),
  })).min(1, "Enter at least one quantity.").max(100, "Save up to 100 items at a time."),
});

/** Puts the counts on the caller's list and sends it: an owner approves it before it becomes stock. */
export async function saveCounts(slug: string, input: { location_id: string; lines: { item_id: string; quantity: string; unit: string; price: string }[] }):
  Promise<{ ok: true; message: string; batchId: string } | { ok: false; message: string }> {
  const { business, role } = await authorize(slug, can.production);
  const parsed = countsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the quantities." };
  const lines: { item_id: string; quantity: string; unit: string; price: string }[] = [];
  for (const l of parsed.data.lines) {
    const price = l.price ? parseMoneyInput(l.price) : null;
    if (l.price && price === null) return { ok: false, message: "Enter prices in naira, like 1500." };
    lines.push({ ...l, price: price === null ? "" : String(price) });
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_stock_counts", { p_business_id: business.id, p_location_id: parsed.data.location_id, p_lines: lines });
  if (error || !data) return { ok: false, message: error ? friendlyDbError(error) : "Something went wrong. Please try again." };
  return { ok: true, batchId: data, message: can.own(role) ? "Saved. Check the list and approve it." : "Sent. It becomes stock once an owner approves it." };
}
