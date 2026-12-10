"use client";

import { Trash2 } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { useConfirm } from "@/components/confirm";
import { Card, Chip, SectionTitle } from "@/components/ui/bits";
import { Button } from "@/components/ui/button";
import { removeEntry, submitList } from "../actions";

type Line = { id: number; lineNo: number; name: string; isNew: boolean; location: string; quantity: number; unit: string; hasCost: boolean };

const qty = (n: number) => new Intl.NumberFormat("en-NG", { maximumFractionDigits: 4 }).format(n);

export function MyList({ slug, batch, lines }: { slug: string; batch: { id: string; reference: string } | null; lines: Line[] }) {
  const [pending, start] = useTransition();
  const [confirm, confirmDialog] = useConfirm();

  if (!batch || lines.length === 0) {
    return <p className="text-center text-muted">Items you add appear here. Nothing counts until an owner approves the list.</p>;
  }
  const run = (fn: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await fn();
      (r.ok ? toast.success : toast.error)(r.message);
    });

  return (
    <section aria-labelledby="my-list">
      <SectionTitle><span id="my-list">Your list · {lines.length} item{lines.length === 1 ? "" : "s"}</span></SectionTitle>
      <p className="mb-3 text-sm text-muted">Saved as you go ({batch.reference}). Send it when you&rsquo;ve counted everything, or send part and start a new list.</p>
      <Card className="mb-4">
        <ul>
          {lines.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-3 border-b border-line py-2 pr-2 pl-4 last:border-b-0 sm:pl-5">
              <span className="min-w-0">
                <span className="block font-medium">
                  {l.name} {l.isNew && <Chip tone="gold" className="ml-1 align-middle">New item</Chip>}
                </span>
                <span className="block text-sm text-muted">
                  <span className="tabular">{qty(l.quantity)} {l.unit}</span> · {l.location} · {l.hasCost ? "cost given" : "no cost"}
                </span>
              </span>
              <button type="button" aria-label={`Remove ${l.name}`} disabled={pending}
                onClick={() => run(() => removeEntry(slug, l.id))}
                className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted active:bg-ink/5 disabled:opacity-50">
                <Trash2 aria-hidden className="size-5" />
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <Button size="lg" block variant="gold" disabled={pending}
        onClick={async () => {
          if (!(await confirm(`Send these ${lines.length} item(s) to an owner for approval? You can't change the list after sending.`))) return;
          run(() => submitList(slug, batch.id));
        }}>
        {pending ? "Sending…" : "Send for approval"}
      </Button>
      {confirmDialog}
    </section>
  );
}
