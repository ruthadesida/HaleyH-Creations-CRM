"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { friendlyDbError } from "@/lib/action-state";
import { authorize, can } from "@/lib/dal";
import { parseMeasurements } from "@/lib/measurements";
import { createClient } from "@/lib/supabase/server";

type Result = { ok: boolean; message: string };
const uuid = z.string().uuid();
const bad = (message = "Refresh the page and try again."): Result => ({ ok: false, message });

// HEIC is turned into JPEG on the phone where it can be; a HEIC that gets here couldn't be, and most screens can't show it.
const PHOTO_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const BY_EXTENSION: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif" };
// Under the 4 MB server-action limit (photos are shrunk on the phone first).
const MAX_PHOTO = 3.5 * 1024 * 1024;

/** Adds a photo of the item being repaired (private storage + a row on the repair). */
export async function uploadRepairPhoto(slug: string, repairId: string, formData: FormData): Promise<Result> {
  const { business, user } = await authorize(slug, can.office);
  if (!uuid.safeParse(repairId).success) return bad();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return bad("Choose a photo.");
  const type = file.type || BY_EXTENSION[file.name.split(".").pop()?.toLowerCase() ?? ""] || "";
  const ext = PHOTO_TYPES[type];
  if (/hei[cf]/.test(type)) return bad("This photo is in HEIC format, which most phones can't open. Take a screenshot of it and add that instead.");
  if (!ext) return bad("That isn't a photo. Use a JPEG, PNG or WebP picture (a screenshot is fine).");
  if (file.size > MAX_PHOTO) return bad("That photo is over 3.5 MB. Take it again or choose a smaller one.");
  const caption = String(formData.get("caption") ?? "").trim().slice(0, 200);

  const supabase = await createClient();
  const { data: repair } = await supabase.from("repairs").select("id").eq("id", repairId).eq("business_id", business.id).maybeSingle();
  if (!repair) return bad();
  const path = `${business.id}/${repairId}/${crypto.randomUUID()}.${ext}`;
  const { error: upError } = await supabase.storage.from("repair-photos").upload(path, file, { contentType: type, upsert: false });
  if (upError) return bad("The photo didn't upload. Check the connection and try again.");
  const { error } = await supabase.from("repair_photos").insert({
    business_id: business.id, repair_id: repairId, path, caption: caption || null, uploaded_by: user.id,
  });
  if (error) return bad(friendlyDbError(error));
  refresh();
  return { ok: true, message: "Photo added." };
}

/** Takes a photo off the repair. It is archived (kept in the history), never deleted. */
export async function archiveRepairPhoto(slug: string, photoId: string): Promise<Result> {
  const { business, user } = await authorize(slug, can.office);
  if (!uuid.safeParse(photoId).success) return bad();
  const supabase = await createClient();
  const { data, error } = await supabase.from("repair_photos")
    .update({ archived_at: new Date().toISOString(), archived_by: user.id })
    .eq("id", photoId).eq("business_id", business.id).is("archived_at", null).select("id");
  if (error) return bad(friendlyDbError(error));
  if (!data?.length) return bad("That photo was already removed.");
  refresh();
  return { ok: true, message: "Photo removed from the repair." };
}

const measurementSchema = z.object({
  unit: z.enum(["cm", "in"]),
  notes: z.string().trim().max(1000, "Keep the notes under 1,000 characters."),
  values: z.record(z.string().max(40), z.string().max(12)),
});

/** Saves the repair's measurement sheet (one per repair; the latest save wins, with who and when). */
export async function saveRepairMeasurements(slug: string, repairId: string, input: z.input<typeof measurementSchema>): Promise<Result> {
  const { business } = await authorize(slug, can.office);
  if (!uuid.safeParse(repairId).success) return bad();
  const parsed = measurementSchema.safeParse(input);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message);
  const m = parseMeasurements(parsed.data.values);
  if (!m.ok) return bad(`${m.field}: enter a number like 36 or 91.5, or leave it blank.`);
  if (Object.keys(m.sizes).length === 0 && !parsed.data.notes) return bad("Fill in at least one measurement or a note.");
  const supabase = await createClient();
  const { error } = await supabase.from("repair_measurements").upsert({
    repair_id: repairId, business_id: business.id, unit: parsed.data.unit, sizes: m.sizes, notes: parsed.data.notes || null,
  }, { onConflict: "repair_id" });
  if (error) return bad(friendlyDbError(error));
  refresh();
  return { ok: true, message: "Measurements saved." };
}
