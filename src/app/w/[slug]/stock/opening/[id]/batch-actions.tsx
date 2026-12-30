"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Drawer } from "vaul";
import { Sheet } from "@/app/w/[slug]/nav";
import { useConfirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { discardOpening, postOpening, returnList, reverseOpening, submitList } from "../actions";

export function BatchActions({ slug, id, status, isOwner, isAuthor = false, canDiscard = false, author = "staff" }: {
  slug: string; id: string; status: string; isOwner: boolean; isAuthor?: boolean;
  /** Owners and production can discard anyone's unposted list (cover when someone is off); others only their own. */
  canDiscard?: boolean; author?: string;
}) {
  const [postKey] = useState(() => crypto.randomUUID());
  const [reverseKey] = useState(() => crypto.randomUUID());
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [confirm, confirmDialog] = useConfirm();
  const run = async (fn: () => Promise<{ ok: boolean; message: string }>, confirmText?: string) => {
    if (confirmText && !(await confirm(confirmText))) return;
    start(async () => {
      const r = await fn();
      (r.ok ? toast.success : toast.error)(r.message);
      if (r.ok) setOpen(false);
    });
  };

  if (status === "entering") {
    if (!isAuthor) {
      return (
        <div className="flex flex-col items-start gap-2">
          <p className="text-muted">{author} is still adding items.{isOwner ? " You can approve it once they send it." : ""}</p>
          {canDiscard && (
            <Button variant="ghost" disabled={pending} onClick={() => run(() => discardOpening(slug, id),
              `Discard ${author}'s list? Nothing has been posted, and they will need to start again.`)}>
              Discard list
            </Button>
          )}
          {confirmDialog}
        </div>
      );
    }
    return (
      <div className="flex flex-wrap gap-2">
        <Link href={`/w/${slug}/stock/opening/add`}
          className="inline-flex h-12 items-center rounded-[var(--radius-card)] bg-ink px-4 font-medium text-ivory transition-transform duration-150 active:scale-[0.97]">
          Keep adding
        </Link>
        <Button variant="gold" disabled={pending} onClick={() => run(() => submitList(slug, id),
          "Send this list to an owner for approval? You can't change it after sending.")}>
          {pending ? "Sending…" : "Send for approval"}
        </Button>
        <Button variant="ghost" disabled={pending} onClick={() => run(() => discardOpening(slug, id), "Discard this list? Nothing has been posted.")}>
          Discard list
        </Button>
        {confirmDialog}
      </div>
    );
  }
  if (status === "draft") {
    return (
      <div className="flex flex-wrap gap-2">
        {isOwner ? (
          <>
            <Button size="lg" disabled={pending} onClick={() => run(() => postOpening(slug, id, postKey),
              "Approve and post this opening stock? It will count as stock on hand from the cutover date, or from today if no cutover date is set in Settings.")}>
              {pending ? "Posting…" : "Approve and post"}
            </Button>
            {!isAuthor && (
              <Button variant="secondary" size="lg" disabled={pending} onClick={() => run(() => returnList(slug, id),
                `Send this list back to ${author} to fix? It isn't posted until it comes back and you approve it.`)}>
                Send back to fix
              </Button>
            )}
          </>
        ) : (
          <p className="text-muted">Waiting for an owner to approve.</p>
        )}
        {(canDiscard || isAuthor) && (
          <Button variant="ghost" disabled={pending} onClick={() => run(() => discardOpening(slug, id), "Discard this list? Nothing has been posted.")}>
            Discard list
          </Button>
        )}
        {confirmDialog}
      </div>
    );
  }
  if (status === "posted" && isOwner) {
    return (
      <Drawer.Root open={open} onOpenChange={setOpen}>
        <Drawer.Trigger asChild><Button variant="danger">Reverse this batch</Button></Drawer.Trigger>
        <Sheet title="Reverse opening stock">
          <form className="flex flex-col gap-4" onSubmit={(e) => {
            e.preventDefault();
            const reason = String(new FormData(e.currentTarget).get("reason") ?? "");
            run(() => reverseOpening(slug, id, reason, reverseKey));
          }}>
            <p className="text-muted">
              This posts the exact opposite of the batch and keeps both in the history. It&rsquo;s refused if any of this stock has
              already been moved or used. Afterwards you can import a corrected file.
            </p>
            <Field label="Reason" htmlFor="rev-reason"><Input id="rev-reason" name="reason" required autoFocus /></Field>
            <Button type="submit" variant="danger" size="lg" block disabled={pending}>{pending ? "Reversing…" : "Reverse batch"}</Button>
          </form>
        </Sheet>
      </Drawer.Root>
    );
  }
  return null;
}
