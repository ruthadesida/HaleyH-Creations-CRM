import "server-only";
import type { OrderMeasurements, OrderPhoto } from "@/app/w/[slug]/orders/[id]/order-media";
import { formatDateTime } from "./dates";
import type { MeasurementUnit } from "./measurements";
import { createClient } from "./supabase/server";

/** An order's live photos and its measurement sheet (row-level security decides who sees them). */
export function loadOrderMedia(businessId: string, orderId: string, timezone: string) {
  return loadMedia("order", businessId, orderId, timezone);
}

/** The same for a repair. */
export function loadRepairMedia(businessId: string, repairId: string, timezone: string) {
  return loadMedia("repair", businessId, repairId, timezone);
}

async function loadMedia(kind: "order" | "repair", businessId: string, orderId: string, timezone: string): Promise<{ photos: OrderPhoto[]; measurements: OrderMeasurements | null }> {
  const supabase = await createClient();
  const [{ data: photos }, { data: m }] = await Promise.all([
    (kind === "order"
      ? supabase.from("order_photos").select("id, caption").eq("business_id", businessId).eq("order_id", orderId)
      : supabase.from("repair_photos").select("id, caption").eq("business_id", businessId).eq("repair_id", orderId))
      .is("archived_at", null).order("created_at"),
    kind === "order"
      ? supabase.from("order_measurements").select("unit, sizes, notes, updated_at, updated_by").eq("business_id", businessId).eq("order_id", orderId).maybeSingle()
      : supabase.from("repair_measurements").select("unit, sizes, notes, updated_at, updated_by").eq("business_id", businessId).eq("repair_id", orderId).maybeSingle(),
  ]);
  let updated: string | null = null;
  if (m) {
    const { data: who } = await supabase.from("profiles").select("full_name").eq("id", m.updated_by).maybeSingle();
    updated = `Updated ${formatDateTime(m.updated_at, timezone)}${who?.full_name ? ` by ${who.full_name}` : ""}`;
  }
  return {
    photos: photos ?? [],
    measurements: m ? { unit: m.unit as MeasurementUnit, sizes: (m.sizes ?? {}) as Record<string, number>, notes: m.notes, updated } : null,
  };
}
