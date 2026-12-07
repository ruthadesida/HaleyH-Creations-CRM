import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isConnectionError, timedFetch, UNAVAILABLE_MESSAGE, UNAVAILABLE_PATH, withDeadline } from "@/lib/supabase/availability";
import { supabaseEnv } from "@/lib/supabase/env";

// /invite: the invite page itself checks the secret token, and is where new staff create their account.
const PUBLIC_PATHS = ["/login", "/signup", "/reset-password", "/auth", "/invite", UNAVAILABLE_PATH];

/**
 * Refreshes the Supabase session cookie on every page request and sends
 * signed-out visitors to /login. This is a convenience only: every Server
 * Action and data read checks the session again, and RLS guards the data.
 */
export async function proxy(request: NextRequest) {
  // An email link whose return address isn't on Supabase's allowed list lands on the site root with ?code=.
  // Hand it to the confirmation handler instead of dropping it.
  if (request.nextUrl.pathname === "/" && request.nextUrl.searchParams.has("code")) {
    const confirm = request.nextUrl.clone();
    confirm.pathname = "/auth/confirm";
    return NextResponse.redirect(confirm);
  }
  // The "can't reach the system" page needs no session and must load even when the database is down.
  if (request.nextUrl.pathname === UNAVAILABLE_PATH) return NextResponse.next({ request });

  let response = NextResponse.next({ request });
  const { url, key } = supabaseEnv();

  const supabase = createServerClient(url, key, {
    global: { fetch: timedFetch },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
        for (const [h, v] of Object.entries(headers ?? {})) response.headers.set(h, v);
      },
    },
  });

  // Validates the token with Supabase Auth (not just decoding the cookie).
  // If Supabase can't be reached, say so within seconds instead of letting the page hang while the auth client
  // retries for up to half a minute.
  let data: Awaited<ReturnType<typeof supabase.auth.getClaims>>["data"] = null;
  try {
    const result = await withDeadline(supabase.auth.getClaims());
    if (result.error && isConnectionError(result.error)) throw result.error;
    data = result.data;
  } catch (error) {
    if (!isConnectionError(error)) throw error;
    const unavailable = request.nextUrl.clone();
    unavailable.pathname = UNAVAILABLE_PATH;
    unavailable.search = "";
    const headers = { "Retry-After": "120", "Cache-Control": "no-store" };
    // Form submissions and data requests get a plain error the page can show; page visits get the full page.
    if (request.method !== "GET" || request.headers.has("next-action")) {
      return new NextResponse(UNAVAILABLE_MESSAGE, { status: 503, headers });
    }
    return NextResponse.rewrite(unavailable, { status: 503, headers });
  }
  const signedIn = Boolean(data?.claims?.sub);
  const path = request.nextUrl.pathname;
  const isPublic = path === "/" || PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

  if (!signedIn && !isPublic) {
    const login = request.nextUrl.clone();
    login.pathname = "/login";
    login.search = "";
    login.searchParams.set("next", path + request.nextUrl.search);
    return NextResponse.redirect(login);
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except static files and images.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)",
  ],
};
