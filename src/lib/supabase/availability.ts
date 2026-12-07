/**
 * When Supabase can't be reached (project paused, network outage), pages must not hang for half a minute while
 * the auth client retries. Every database call gets a time limit, auth checks get a shorter deadline, and a
 * failure to connect sends people to /unavailable with a plain message instead of a wrong one
 * ("password doesn't match") or an endless spinner.
 */

export const UNAVAILABLE_PATH = "/unavailable";
export const UNAVAILABLE_MESSAGE =
  "The system is temporarily unavailable. Please try again in a few minutes.";

/** Longest a single sign-in request to Supabase may take. */
export const REQUEST_TIMEOUT_MS = 10_000;
/**
 * A page gives up on the sign-in check (which retries on its own) after AUTH_DEADLINE_MS, but only if a request
 * to Supabase has actually failed meanwhile. A slow but working Supabase is waited for until AUTH_HARD_DEADLINE_MS,
 * which is longer than one sign-in request may take: giving up on a token refresh that then succeeds in the
 * background would lose the new session cookie and sign the person out.
 */
export const AUTH_DEADLINE_MS = 6_000;
export const AUTH_HARD_DEADLINE_MS = 12_000;

/** When a request to Supabase last failed to connect or timed out (shared by every request in this process). */
let lastFailureAt = 0;
export function noteConnectionFailure(at = Date.now()) {
  lastFailureAt = at;
}

export class ServiceUnavailableError extends Error {
  constructor() {
    super(UNAVAILABLE_MESSAGE);
    this.name = "ServiceUnavailableError";
  }
}

/** True for "couldn't reach Supabase" errors, false for real answers such as wrong password or no permission. */
export function isConnectionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, status, code, message } = error as { name?: unknown; status?: unknown; code?: unknown; message?: unknown };
  // Database queries report a failed connection as { code: "", message: "TypeError: fetch failed" } (or a timeout).
  if (code === "" && typeof message === "string" && /^(TypeError: fetch failed|TimeoutError)/.test(message)) {
    return true;
  }
  return (
    name === "ServiceUnavailableError" ||
    name === "AuthRetryableFetchError" ||
    name === "TimeoutError" ||
    (name === "TypeError" && /fetch failed/i.test(String((error as Error).message))) ||
    status === 0
  );
}

/**
 * Rejects with ServiceUnavailableError if `work` hasn't finished within `ms` and a request to Supabase has failed
 * since it started, or in any case after `hardMs`.
 */
export function withDeadline<T>(work: Promise<T>, ms = AUTH_DEADLINE_MS, hardMs = AUTH_HARD_DEADLINE_MS): Promise<T> {
  const startedAt = Date.now();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const deadline = new Promise<never>((_, reject) => {
    timers.push(setTimeout(() => { if (lastFailureAt >= startedAt) reject(new ServiceUnavailableError()); }, ms));
    timers.push(setTimeout(() => reject(new ServiceUnavailableError()), Math.max(ms, hardMs)));
  });
  return Promise.race([work, deadline]).finally(() => timers.forEach(clearTimeout));
}

/** Data requests (imports of thousands of rows, reports, uploads) may legitimately take longer. */
export const DATA_TIMEOUT_MS = 60_000;

/**
 * fetch for the Supabase clients: the same, but gives up on a request that hangs. Sign-in checks (/auth/v1/) are
 * quick when Supabase is up, so they get REQUEST_TIMEOUT_MS; everything else gets DATA_TIMEOUT_MS.
 */
export const timedFetch: typeof fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const timeout = AbortSignal.timeout(url.includes("/auth/v1/") ? REQUEST_TIMEOUT_MS : DATA_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(input, { ...init, signal }).catch((error: unknown) => {
    // Not when the caller cancelled the request on purpose: that says nothing about Supabase.
    if (!init?.signal?.aborted) noteConnectionFailure();
    throw error;
  });
};
