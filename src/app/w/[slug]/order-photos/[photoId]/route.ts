import { getUser } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";

/**
 * Serves an order photo from private storage. Row-level security decides who may see it: the office, and
 * production for orders it has a job for.
 */
export async function GET(_request: Request, { params }: RouteContext<"/w/[slug]/order-photos/[photoId]">) {
  const { slug, photoId } = await params;
  if (!(await getUser()) || !/^[0-9a-f-]{36}$/i.test(photoId)) return new Response("Not found", { status: 404 });
  const supabase = await createClient();
  const { data: business } = await supabase.from("businesses").select("id").eq("slug", slug).maybeSingle();
  if (!business) return new Response("Not found", { status: 404 });
  const { data: photo } = await supabase.from("order_photos").select("path").eq("id", photoId).eq("business_id", business.id).maybeSingle();
  if (!photo) return new Response("Not found", { status: 404 });
  const { data: file, error } = await supabase.storage.from("order-photos").download(photo.path);
  if (error || !file) return new Response("Not found", { status: 404 });
  const type = file.type.startsWith("image/") ? file.type : "application/octet-stream";
  return new Response(file, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": "inline",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
