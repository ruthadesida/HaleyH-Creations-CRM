"use client";

import { Plus, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Drawer } from "vaul";
import { Sheet } from "@/app/w/[slug]/nav";
import { MakerHint } from "@/components/maker-hint";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { PAYMENT_METHOD_LABEL } from "@/lib/labels";
import { formatMoney } from "@/lib/money";
import { type UnitRow, unitOptions } from "@/lib/units";
import { approveFee, assignMaker, issueMaterials, moveForMaker, recordMakerPayment, recordQc, returnMaterials, setJobCosts, setJobMaterials } from "../actions";

type Result = { ok: boolean; message: string };
type MoveItem = { id: string; name: string; unit: string; suggested: number; hint?: string };
type Loc = { id: string; name: string };
/** How a sheet's opening button looks: a small link by default, or a full button where it is the next step. */
type Trigger = { label: string; variant?: "primary" | "secondary" | "gold" | "ghost" };

/** Sheet with one quantity per material, a location and a date. Used for issue, return and maker transfers. */
export function MoveSheet({ slug, jobId, kind, items, locations, defaultLocation, today, label }: {
  slug: string;
  jobId: string;
  kind: "issue" | "return" | "send" | "back";
  items: MoveItem[];
  locations: Loc[];
  defaultLocation?: string;
  today: string;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [qty, setQty] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const copy = {
    issue: { loc: "Take from", title: "Issue materials to this job", note: "Issued material is used up here, once. Its value moves into this job." },
    return: { loc: "Return to", title: "Return unused materials", note: "Comes back into stock at the cost it was issued at." },
    send: { loc: "Send from", title: "Send materials to the maker", note: "Still your stock, held by the maker, and still reserved for this job." },
    back: { loc: "Bring back to", title: "Bring materials back from the maker", note: "Moves the stock back to your store." },
  }[kind];
  const reset = () => {
    setQty(Object.fromEntries(items.map((i) => [i.id, i.suggested > 0 ? String(i.suggested) : ""])));
  };

  return (
    <Drawer.Root open={open} onOpenChange={(o) => { setOpen(o); if (o) reset(); }}>
      <Drawer.Trigger asChild><Button variant={kind === "issue" ? "primary" : "secondary"}>{label}</Button></Drawer.Trigger>
      <Sheet title={copy.title}>
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const input = {
            location: String(fd.get("location") ?? ""), effective_date: String(fd.get("effective_date") ?? ""),
            idempotency_key: key, lines: items.map((i) => ({ item: i.id, qty: qty[i.id] ?? "" })),
          };
          start(async () => {
            const r: Result = kind === "issue" ? await issueMaterials(slug, jobId, input)
              : kind === "return" ? await returnMaterials(slug, jobId, input)
                : await moveForMaker(slug, jobId, kind, input);
            (r.ok ? toast.success : toast.error)(r.message);
            if (r.ok) { setOpen(false); setKey(crypto.randomUUID()); }
          });
        }}>
          <p className="text-sm text-muted">{copy.note}</p>
          {items.map((i) => (
            <Field key={i.id} label={`${i.name} (${i.unit})`} htmlFor={`mv-${kind}-${i.id}`} hint={i.hint}>
              <Input id={`mv-${kind}-${i.id}`} inputMode="decimal" placeholder="0" value={qty[i.id] ?? ""}
                onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} />
            </Field>
          ))}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={copy.loc} htmlFor={`mv-${kind}-loc`}>
              <Select id={`mv-${kind}-loc`} name="location" defaultValue={defaultLocation ?? locations[0]?.id}>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </Field>
            <Field label="Date" htmlFor={`mv-${kind}-date`}>
              <Input id={`mv-${kind}-date`} name="effective_date" type="date" defaultValue={today} max={today} />
            </Field>
          </div>
          <Button type="submit" size="lg" block disabled={pending}>{pending ? "Saving…" : label}</Button>
        </form>
      </Sheet>
    </Drawer.Root>
  );
}

/** QC inspection: checklist, then how many passed, need rework, or are rejected. */
export function QcSheet({ slug, jobId, checklist, remaining, locations, defaultLocation, today }: {
  slug: string; jobId: string; checklist: string[]; remaining: number; locations: Loc[]; defaultLocation?: string; today: string;
}) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [passed, setPassed] = useState("");
  const [defects, setDefects] = useState("");
  const [pending, start] = useTransition();
  const toggle = (c: string, ok: boolean) => {
    const next = { ...checks, [c]: ok };
    setChecks(next);
    // Suggest, never overwrite: only fill fields the inspector hasn't typed in.
    if (!ok && passed === String(remaining)) setPassed("");
    if (!ok && !defects.includes(c)) setDefects(defects ? `${defects}; ${c}` : c);
  };
  return (
    <Drawer.Root open={open} onOpenChange={(o) => {
      setOpen(o);
      if (o) { setChecks(Object.fromEntries(checklist.map((c) => [c, true]))); setPassed(String(remaining)); setDefects(""); }
    }}>
      <Drawer.Trigger asChild><Button variant="gold">Record QC</Button></Drawer.Trigger>
      <Sheet title="Quality check">
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          start(async () => {
            const r = await recordQc(slug, jobId, {
              passed, rework: String(fd.get("rework") ?? ""), rejected: String(fd.get("rejected") ?? ""),
              results: checks, defects, instructions: String(fd.get("instructions") ?? ""),
              to: String(fd.get("to") ?? ""), effective_date: String(fd.get("effective_date") ?? ""), idempotency_key: key,
            });
            (r.ok ? toast.success : toast.error)(r.message);
            if (r.ok) { setOpen(false); setKey(crypto.randomUUID()); }
          });
        }}>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 font-medium">Checklist</legend>
            {checklist.map((c) => (
              <label key={c} className="flex min-h-11 items-center gap-3">
                <input type="checkbox" className="size-6 accent-[var(--color-ink)]" checked={checks[c] !== false}
                  onChange={(e) => toggle(c, e.target.checked)} />
                {c}
              </label>
            ))}
          </fieldset>
          <p className="text-sm text-muted">{remaining} item{remaining === 1 ? "" : "s"} still to inspect.</p>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Passed" htmlFor="qc-passed"><Input id="qc-passed" inputMode="numeric" value={passed} onChange={(e) => setPassed(e.target.value)} /></Field>
            <Field label="Rework" htmlFor="qc-rework"><Input id="qc-rework" name="rework" inputMode="numeric" placeholder="0" /></Field>
            <Field label="Rejected" htmlFor="qc-rejected"><Input id="qc-rejected" name="rejected" inputMode="numeric" placeholder="0" /></Field>
          </div>
          <Field label="Defects found" htmlFor="qc-defects" optional hint="Required for rework or rejected items.">
            <Textarea id="qc-defects" rows={2} value={defects} onChange={(e) => setDefects(e.target.value)} />
          </Field>
          <Field label="What to fix" htmlFor="qc-instructions" optional><Textarea id="qc-instructions" name="instructions" rows={2} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Passed items go to" htmlFor="qc-to">
              <Select id="qc-to" name="to" defaultValue={defaultLocation}>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </Field>
            <Field label="Date" htmlFor="qc-date"><Input id="qc-date" name="effective_date" type="date" defaultValue={today} max={today} /></Field>
          </div>
          <Button type="submit" size="lg" block disabled={pending}>{pending ? "Saving…" : "Save inspection"}</Button>
          <p className="text-sm text-muted">Passed items become finished stock you can sell. Rejected items go to Quarantine. Rework goes back to the maker.</p>
        </form>
      </Sheet>
    </Drawer.Root>
  );
}

type PlanItem = { id: string; name: string; code: string; kind?: string; base_unit: string; purchase_unit: string | null };
type PlanRow = { key: number; item: string; qty: string; unit: string; price: string };

/** Pick one or more materials from stock for this job, each with how much the whole job needs. */
export function PlanSheet({ slug, jobId, items, units, trigger, prices, currency = "NGN" }: {
  slug: string; jobId: string; trigger?: Trigger; items: PlanItem[]; units: UnitRow[];
  /** Kobo per base unit for each material, for those who may see costs (then a price is asked for each line). */
  prices?: Record<string, number | null>;
  currency?: string;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<PlanRow[]>([{ key: 0, item: "", qty: "", unit: "", price: "" }]);
  const [next, setNext] = useState(1);
  const [pending, start] = useTransition();
  const byId = new Map(items.map((i) => [i.id, i]));
  const raw = items.filter((i) => i.kind !== "packaging");
  const packaging = items.filter((i) => i.kind === "packaging");
  const update = (key: number, patch: Partial<PlanRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const reset = () => { setRows([{ key: 0, item: "", qty: "", unit: "", price: "" }]); setNext(1); };
  const filled = rows.filter((r) => r.item);
  const priced = prices !== undefined;
  const naira = (kobo: number | null | undefined) => (kobo ? String(Math.round(kobo) / 100) : "");
  const lineTotal = (r: PlanRow) => {
    const it = byId.get(r.item);
    const q = Number(r.qty.replace(/,/g, "")), pr = Number(r.price.replace(/[₦,\s]/g, ""));
    if (!it || !q || !pr || (r.unit && r.unit !== it.base_unit)) return null;
    return Math.round(q * pr * 100);
  };
  const totals = filled.map(lineTotal);
  const sum = totals.every((t) => t !== null) && totals.length ? totals.reduce<number>((a, b) => a + (b ?? 0), 0) : null;
  const option = (i: PlanItem) => <option key={i.id} value={i.id}>{i.name} ({i.code})</option>;

  return (
    <Drawer.Root open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
      <Drawer.Trigger asChild>{trigger
        ? <Button variant={trigger.variant ?? "primary"}>{trigger.label}</Button>
        : <Button variant="ghost" size="sm">Plan materials</Button>}</Drawer.Trigger>
      <Sheet title="Add materials">
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          if (priced && filled.some((x) => !x.price.trim())) { toast.error("Enter the price of each material."); return; }
          start(async () => {
            const r = await setJobMaterials(slug, jobId, filled.map((x) => ({
              item: x.item, qty: x.qty, unit: x.unit || unitOptions(byId.get(x.item), units)[0] || "", ...(priced ? { price: x.price } : {}),
            })));
            (r.ok ? toast.success : toast.error)(r.message);
            if (r.ok) { setOpen(false); reset(); }
          });
        }}>
          <p className="text-sm text-muted">Pick each material this job needs from your stock, with the total for the whole job (for example lining, zip, underlay, thread).</p>
          <ol className="flex flex-col gap-3">
            {rows.map((r, n) => {
              const opts = unitOptions(byId.get(r.item), units);
              return (
                <li key={r.key} className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line p-3">
                  <div className="flex items-end gap-2">
                    <Field label={`Material ${n + 1}`} htmlFor={`plan-item-${r.key}`} className="min-w-0 flex-1">
                      <Select id={`plan-item-${r.key}`} value={r.item} onChange={(e) => update(r.key, { item: e.target.value, unit: "", price: naira(prices?.[e.target.value]) })}>
                        <option value="">Choose a material</option>
                        {packaging.length > 0 ? (
                          <>
                            <optgroup label="Materials">{raw.map(option)}</optgroup>
                            <optgroup label="Packaging">{packaging.map(option)}</optgroup>
                          </>
                        ) : raw.map(option)}
                      </Select>
                    </Field>
                    {rows.length > 1 && (
                      <Button variant="ghost" size="icon" aria-label={`Remove material ${n + 1}`}
                        onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}><X aria-hidden /></Button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Total for the job" htmlFor={`plan-qty-${r.key}`}>
                      <Input id={`plan-qty-${r.key}`} inputMode="decimal" value={r.qty} onChange={(e) => update(r.key, { qty: e.target.value })} />
                    </Field>
                    <Field label="Unit" htmlFor={`plan-unit-${r.key}`}>
                      <Select id={`plan-unit-${r.key}`} disabled={!r.item} value={r.unit || opts[0] || ""} onChange={(e) => update(r.key, { unit: e.target.value })}>
                        {opts.map((u) => <option key={u} value={u}>{u}</option>)}
                      </Select>
                    </Field>
                  </div>
                  {priced && (
                    <Field label={`Price per ${byId.get(r.item)?.base_unit ?? "unit"} (₦)`} htmlFor={`plan-price-${r.key}`}
                      hint={lineTotal(r) !== null ? `For this job: ${formatMoney(lineTotal(r)!, currency)}` : r.item && !prices?.[r.item] ? "No price on record yet: enter what you pay." : undefined}>
                      <Input id={`plan-price-${r.key}`} inputMode="decimal" value={r.price} disabled={!r.item}
                        onChange={(e) => update(r.key, { price: e.target.value })} placeholder="e.g. 1500" />
                    </Field>
                  )}
                </li>
              );
            })}
          </ol>
          <Button variant="secondary" onClick={() => { setRows((rs) => [...rs, { key: next, item: "", qty: "", unit: "", price: "" }]); setNext((k) => k + 1); }}>
            <Plus aria-hidden /> Add another material
          </Button>
          {priced && sum !== null && sum > 0 && (
            <p className="flex items-baseline justify-between"><span className="text-muted">Materials for this job</span><span className="font-display text-xl tabular">{formatMoney(sum, currency)}</span></p>
          )}
          <Button type="submit" size="lg" block disabled={pending || filled.length === 0}>
            {pending ? "Saving…" : filled.length > 1 ? `Save ${filled.length} materials` : "Save material"}
          </Button>
          <p className="text-sm text-muted">A material already on the job gets the new total. Type 0 to drop it from the plan.</p>
        </form>
      </Sheet>
    </Drawer.Root>
  );
}

export function AssignSheet({ slug, jobId, makers, maker, due, trigger }: {
  slug: string; jobId: string; trigger?: Trigger; makers: { id: string; name: string; is_external: boolean }[]; maker: string; due: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <Drawer.Root open={open} onOpenChange={setOpen}>
      <Drawer.Trigger asChild>{trigger
        ? <Button variant={trigger.variant ?? "primary"}>{trigger.label}</Button>
        : <Button variant="ghost" size="sm">Change maker or due date</Button>}</Drawer.Trigger>
      <Sheet title="Maker and due date">
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          start(async () => {
            const r = await assignMaker(slug, jobId, { maker: String(fd.get("maker") ?? ""), due_date: String(fd.get("due_date") ?? "") });
            (r.ok ? toast.success : toast.error)(r.message);
            if (r.ok) setOpen(false);
          });
        }}>
          <Field label="Maker" htmlFor="as-maker">
            <Select id="as-maker" name="maker" defaultValue={maker}>
              <option value="">Not assigned</option>
              {makers.map((m) => <option key={m.id} value={m.id}>{m.name}{m.is_external ? " (external)" : ""}</option>)}
            </Select>
          </Field>
          <MakerHint slug={slug} canAdd />
          <Field label="Due" htmlFor="as-due" optional><Input id="as-due" name="due_date" type="date" defaultValue={due} /></Field>
          <Button type="submit" size="lg" block disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
        </form>
      </Sheet>
    </Drawer.Root>
  );
}

/** Owner: labour and other direct costs for the whole job (part of what each finished item costs). */
export function CostsSheet({ slug, jobId, labour, other }: { slug: string; jobId: string; labour: string; other: string }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <Drawer.Root open={open} onOpenChange={setOpen}>
      <Drawer.Trigger asChild><Button variant="ghost" size="sm">Edit labour and costs</Button></Drawer.Trigger>
      <Sheet title="Labour and other costs">
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          start(async () => {
            const r = await setJobCosts(slug, jobId, String(fd.get("labour") ?? ""), String(fd.get("other") ?? ""));
            (r.ok ? toast.success : toast.error)(r.message);
            if (r.ok) setOpen(false);
          });
        }}>
          <Field label="Agreed maker labour for the whole job (₦)" htmlFor="c-labour"><Input id="c-labour" name="labour" inputMode="decimal" defaultValue={labour} /></Field>
          <Field label="Other direct costs (₦)" htmlFor="c-other" optional hint="e.g. embroidery done outside, dyeing"><Input id="c-other" name="other" inputMode="decimal" defaultValue={other} /></Field>
          <Button type="submit" size="lg" block disabled={pending}>{pending ? "Saving…" : "Save costs"}</Button>
          <p className="text-sm text-muted">Can only change before any items are finished, so finished stock is costed consistently.</p>
        </form>
      </Sheet>
    </Drawer.Root>
  );
}

/** Owner: approve what the maker is owed, and record payments (manually). */
export function FeeSheet({ slug, jobId, makerId, suggested, approved, today }: {
  slug: string; jobId: string; makerId: string; suggested: string; approved: boolean; today: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <Drawer.Root open={open} onOpenChange={setOpen}>
      <Drawer.Trigger asChild><Button variant="secondary" size="sm">{approved ? "Record maker payment" : "Approve amount owed"}</Button></Drawer.Trigger>
      <Sheet title={approved ? "Record maker payment" : "Approve amount owed"}>
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          start(async () => {
            const r = approved
              ? await recordMakerPayment(slug, {
                maker: makerId, job: jobId, paid_on: String(fd.get("paid_on") ?? ""), amount: String(fd.get("amount") ?? ""),
                method: String(fd.get("method") ?? "cash") as "cash", reference: String(fd.get("reference") ?? ""),
              })
              : await approveFee(slug, jobId, String(fd.get("amount") ?? ""));
            (r.ok ? toast.success : toast.error)(r.message);
            if (r.ok) setOpen(false);
          });
        }}>
          <Field label={approved ? "Amount paid (₦)" : "Amount owed to the maker (₦)"} htmlFor="fee-amount">
            <Input id="fee-amount" name="amount" inputMode="decimal" defaultValue={approved ? "" : suggested} />
          </Field>
          {approved && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Method" htmlFor="fee-method">
                <Select id="fee-method" name="method" defaultValue="cash">
                  {Object.entries(PAYMENT_METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
              <Field label="Date paid" htmlFor="fee-date"><Input id="fee-date" name="paid_on" type="date" defaultValue={today} max={today} /></Field>
              <Field label="Reference" htmlFor="fee-ref" optional><Input id="fee-ref" name="reference" /></Field>
            </div>
          )}
          <Button type="submit" size="lg" block disabled={pending}>{pending ? "Saving…" : approved ? "Record payment" : "Approve"}</Button>
          {approved && <p className="text-sm text-muted">Recorded manually; this doesn&rsquo;t check your bank.</p>}
        </form>
      </Sheet>
    </Drawer.Root>
  );
}
