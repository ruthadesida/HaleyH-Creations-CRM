import "server-only";
import type { OrderMeasurements, OrderPhoto } from "@/app/w/[slug]/orders/[id]/order-media";
import { formatDateTime } from "./dates";
import type { MeasurementUnit } from "./measurements";
import { createClient } from "./supabase/server";

/** An order's live photos and its measurement sheet (row-level security decides who sees them). */
export async function loadOrderMedia(businessId: string, orderId: string, timezone: string): Promise<{ photos: OrderPhoto[]; measurements: OrderMeasurements | null }> {
  const supabase = await createClient();
  const [{ data: photos }, { data: m }] = await Promise.all([
    supabase.from("order_photos").select("id, caption").eq("business_id", businessId).eq("order_id", orderId)
      .is("archived_at", null).order("created_at"),
    supabase.from("order_measurements").select("unit, sizes, notes, updated_at, updated_by").eq("business_id", businessId)
      .eq("order_id", orderId).maybeSingle(),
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
