"use client";

import { Camera, Ruler, X } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Drawer } from "vaul";
import { Sheet } from "@/app/w/[slug]/nav";
import { useConfirm } from "@/components/confirm";
import { Card, SectionTitle } from "@/components/ui/bits";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { formatMeasurement, MEASUREMENT_FIELDS, measurementLabel, type MeasurementUnit } from "@/lib/measurements";
import { shrinkImage } from "@/lib/shrink-image";
import { archiveRepairPhoto, saveRepairMeasurements, uploadRepairPhoto } from "../../repairs/[id]/media-actions";
import { archiveOrderPhoto, saveOrderMeasurements, uploadOrderPhoto } from "./media-actions";

type Kind = "order" | "repair";
const ACTIONS = {
  order: { upload: uploadOrderPhoto, archive: archiveOrderPhoto, save: saveOrderMeasurements, photos: "order-photos" },
  repair: { upload: uploadRepairPhoto, archive: archiveRepairPhoto, save: saveRepairMeasurements, photos: "repair-photos" },
} as const;

export type OrderPhoto = { id: string; caption: string | null };
export type OrderMeasurements = { unit: MeasurementUnit; sizes: Record<string, number>; notes: string | null; updated: string | null };

/** Photos of what the customer wants, and their measurements. `editable` for the office; production only views. */
export function OrderMedia({ slug, orderId, photos, measurements, prefill, editable, title = "Photos & measurements", kind = "order" }: {
  slug: string;
  orderId: string;
  photos: OrderPhoto[];
  measurements: OrderMeasurements | null;
  /** From the customer's profile, used to start an empty sheet. */
  prefill?: { unit: MeasurementUnit; sizes: Record<string, number> } | null;
  editable: boolean;
  title?: string;
  /** An order (default) or a repair: the same sheet, stored with that record. */
  kind?: Kind;
}) {
  const a = ACTIONS[kind];
  const [pending, start] = useTransition();
  const [uploading, setUploading] = useState(0);
  const [confirm, confirmDialog] = useConfirm();
  const [viewing, setViewing] = useState<OrderPhoto | null>(null);
  const src = (id: string) => `/w/${slug}/${a.photos}/${id}`;

  function addPhotos(files: FileList | null) {
    const list = Array.from(files ?? []).slice(0, 10);
    if (!list.length) return;
    setUploading(list.length);
    // Inside a transition, like every other action, so the page refresh after each upload completes.
    start(async () => {
    let added = 0;
    for (const f of list) {
      try {
        const fd = new FormData();
        fd.set("file", await shrinkImage(f));
        const r = await a.upload(slug, orderId, fd);
        if (r.ok) added++;
        else toast.error(r.message);
      } catch (e) {
        // A dropped connection or a server error: always say so, never fail silently.
        console.error("Photo upload failed", e);
        toast.error("The photo didn't upload. Check the connection and try again.");
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (added) toast.success(added === 1 ? "Photo added." : `${added} photos added.`);
    });
  }

  const filled = measurements ? MEASUREMENT_FIELDS.filter((f) => measurements.sizes[f.key] !== undefined) : [];
  const extra = measurements ? Object.keys(measurements.sizes).filter((k) => !MEASUREMENT_FIELDS.some((f) => f.key === k)) : [];

  return (
    <section>
      <SectionTitle>{title}</SectionTitle>
      <Card className="flex flex-col gap-5 p-4">
        <div className="flex flex-col gap-3">
          <p className="font-medium">Photos of the item</p>
          {photos.length > 0 ? (
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {photos.map((p) => (
                <li key={p.id} className="relative">
                  <button type="button" onClick={() => setViewing(p)} aria-label={`View photo${p.caption ? `: ${p.caption}` : ""}`}
                    className="block aspect-square w-full overflow-hidden rounded-lg bg-ink/5 active:scale-[0.98] transition-transform duration-150">
                    {/* eslint-disable-next-line @next/next/no-img-element -- private, served by our own route */}
                    <img src={src(p.id)} alt={p.caption ?? "Photo of the item"} loading="lazy" className="size-full object-cover" />
                  </button>
                  {editable && (
                    <button type="button" disabled={pending} aria-label={`Remove this photo from the ${kind}`}
                      onClick={async () => {
                        if (!(await confirm(`Remove this photo from the ${kind}? It stays in the history.`))) return;
                        start(async () => { const r = await a.archive(slug, p.id); (r.ok ? toast.success : toast.error)(r.message); });
                      }}
                      className="absolute top-0 right-0 flex size-11 items-center justify-center rounded-full bg-ink/70 text-ivory">
                      <X aria-hidden className="size-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{editable ? (kind === "repair" ? "Add a picture of the item and the damage to fix." : "Add a picture of the dress, shoe or bag the customer wants (a screenshot is fine).") : `No photos on this ${kind}.`}</p>
          )}
          {editable && (
            <label className={`inline-flex h-12 cursor-pointer items-center justify-center gap-2 self-start rounded-[var(--radius-card)] border border-line px-4 font-medium transition-transform duration-150 active:scale-[0.97] ${uploading ? "opacity-60" : ""}`}>
              <Camera aria-hidden className="size-5" /> {uploading ? `Uploading ${uploading}…` : "Add photos"}
              <input type="file" accept="image/*" multiple className="sr-only" disabled={uploading > 0}
                onChange={(e) => { addPhotos(e.target.files); e.target.value = ""; }} />
            </label>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-4">
          <div className="flex items-center justify-between gap-3">
            <p className="font-medium">Measurements{measurements ? ` (${measurements.unit === "in" ? "inches" : "cm"})` : ""}</p>
            {editable && <MeasurementSheet kind={kind} slug={slug} orderId={orderId} current={measurements} prefill={prefill ?? null} />}
          </div>
          {measurements && (filled.length > 0 || extra.length > 0) ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
              {[...filled.map((f) => f.key as string), ...extra].map((k) => (
                <div key={k}>
                  <dt className="text-sm text-muted">{measurementLabel(k)}</dt>
                  <dd className="tabular font-medium">{formatMeasurement(measurements.sizes[k], measurements.unit)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-muted">{editable ? "No measurements yet." : `No measurements on this ${kind}.`}</p>
          )}
          {measurements?.notes && <p className="text-sm whitespace-pre-line">{measurements.notes}</p>}
          {measurements?.updated && <p className="text-xs text-muted">{measurements.updated}</p>}
        </div>
      </Card>

      <Drawer.Root open={viewing !== null} onOpenChange={(o) => !o && setViewing(null)}>
        <Sheet title={viewing?.caption || "Photo of the item"}>
          {viewing && (
            // eslint-disable-next-line @next/next/no-img-element -- private, served by our own route
            <img src={src(viewing.id)} alt={viewing.caption ?? "Photo of the item"} className="mx-auto max-h-[70dvh] w-auto rounded-lg" />
          )}
        </Sheet>
      </Drawer.Root>
      {confirmDialog}
    </section>
  );
}

function MeasurementSheet({ kind, slug, orderId, current, prefill }: {
  kind: Kind; slug: string; orderId: string; current: OrderMeasurements | null; prefill: { unit: MeasurementUnit; sizes: Record<string, number> } | null;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const startFrom = current ?? (prefill ? { unit: prefill.unit, sizes: prefill.sizes, notes: null } : null);
  const [unit, setUnit] = useState<MeasurementUnit>(startFrom?.unit ?? "in");

  return (
    <Drawer.Root open={open} onOpenChange={setOpen}>
      <Drawer.Trigger asChild>
        <Button variant="secondary" size="sm"><Ruler aria-hidden /> {current ? "Edit" : "Add measurements"}</Button>
      </Drawer.Trigger>
      <Sheet title="Measurements">
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const values: Record<string, string> = {};
          for (const f of MEASUREMENT_FIELDS) values[f.key] = String(fd.get(`m-${f.key}`) ?? "");
          start(async () => {
            const r = await ACTIONS[kind].save(slug, orderId, { unit, notes: String(fd.get("m-notes") ?? ""), values });
            (r.ok ? toast.success : toast.error)(r.message);
            if (r.ok) setOpen(false);
          });
        }}>
          {!current && prefill && <p className="text-sm text-muted">Started from the customer&rsquo;s profile. Check them before saving.</p>}
          <Field label="Measured in" htmlFor="m-unit">
            <Select id="m-unit" value={unit} onChange={(e) => setUnit(e.target.value as MeasurementUnit)}>
              <option value="in">Inches</option>
              <option value="cm">Centimetres</option>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            {MEASUREMENT_FIELDS.map((f) => (
              <Field key={f.key} label={f.label} htmlFor={`m-${f.key}`}>
                <Input id={`m-${f.key}`} name={`m-${f.key}`} inputMode="decimal" defaultValue={startFrom?.sizes[f.key] ?? ""} />
              </Field>
            ))}
          </div>
          <Field label="Notes" htmlFor="m-notes" optional hint="Fit, style changes, or any other measurement.">
            <Textarea id="m-notes" name="m-notes" rows={3} defaultValue={startFrom?.notes ?? ""} />
          </Field>
          <Button type="submit" size="lg" block disabled={pending}>{pending ? "Saving…" : "Save measurements"}</Button>
        </form>
      </Sheet>
    </Drawer.Root>
  );
}
