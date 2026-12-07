import { describe, expect, it, vi } from "vitest";
import { isConnectionError, noteConnectionFailure, ServiceUnavailableError, withDeadline } from "./availability";

describe("isConnectionError", () => {
  it("recognises the ways Supabase reports it can't be reached", () => {
    expect(isConnectionError({ name: "AuthRetryableFetchError", status: 0 })).toBe(true);
    expect(isConnectionError(new ServiceUnavailableError())).toBe(true);
    expect(isConnectionError(Object.assign(new TypeError("fetch failed")))).toBe(true);
    expect(isConnectionError({ code: "", message: "TypeError: fetch failed", details: "" })).toBe(true);
    expect(isConnectionError({ code: "", message: "TimeoutError: The operation was aborted due to timeout" })).toBe(true);
    expect(isConnectionError({ name: "TimeoutError" })).toBe(true);
  });

  it("leaves real answers alone", () => {
    expect(isConnectionError({ name: "AuthApiError", status: 400, code: "invalid_credentials" })).toBe(false);
    expect(isConnectionError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isConnectionError({ name: "AbortError" })).toBe(false);
    expect(isConnectionError({ code: "", message: "AbortError: This operation was aborted" })).toBe(false);
    expect(isConnectionError(null)).toBe(false);
    expect(isConnectionError(undefined)).toBe(false);
  });
});

describe("withDeadline", () => {
  it("passes the result through when it arrives in time", async () => {
    await expect(withDeadline(Promise.resolve("ok"), 1000)).resolves.toBe("ok");
  });

  it("gives up early only when a request to Supabase has failed", async () => {
    vi.useFakeTimers();
    const result = withDeadline(new Promise(() => {}), 6000, 12000);
    noteConnectionFailure();
    vi.advanceTimersByTime(6000);
    await expect(result).rejects.toBeInstanceOf(ServiceUnavailableError);
    vi.useRealTimers();
  });

  it("keeps waiting for a slow but working Supabase until the hard limit", async () => {
    vi.useFakeTimers();
    vi.advanceTimersByTime(1000); // any earlier failure is now in the past
    let settled = false;
    const result = withDeadline(new Promise(() => {}), 6000, 12000);
    result.catch(() => { settled = true; });
    vi.advanceTimersByTime(6000);
    await Promise.resolve();
    expect(settled).toBe(false);
    vi.advanceTimersByTime(6000);
    await expect(result).rejects.toBeInstanceOf(ServiceUnavailableError);
    vi.useRealTimers();
  });
});
