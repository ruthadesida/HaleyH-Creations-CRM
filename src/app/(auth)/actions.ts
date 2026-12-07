"use server";

import { redirect } from "next/navigation";
import { type ActionState, fieldErrors, formValues } from "@/lib/action-state";
import { CAPTCHA_FAILED_MESSAGE, captchaToken, isCaptchaError } from "@/lib/captcha";
import { isConnectionError, UNAVAILABLE_MESSAGE, withDeadline } from "@/lib/supabase/availability";
import { createClient } from "@/lib/supabase/server";
import {
  newPasswordSchema,
  resetRequestSchema,
  safeNext,
  signInSchema,
  signUpSchema,
} from "@/lib/validation/auth";

/**
 * Base URL for links in emails. Comes from server config, never from request
 * headers, so a forged Host/Origin can't point a reset link at another site.
 */
function siteOrigin() {
  const url = process.env.SITE_URL;
  if (url) return url.replace(/\/+$/, "");
  if (process.env.NODE_ENV !== "production") return "http://localhost:3000";
  throw new Error("SITE_URL is not configured.");
}

/** The form's answer when Supabase can't be reached: say so, rather than "wrong password" or a long wait. */
function unavailable(formData: FormData): ActionState {
  return { message: UNAVAILABLE_MESSAGE, values: formValues(formData) };
}

/** Auth calls may retry on their own; give up after 15 seconds once a request has failed, 20 at most. */
const AUTH_ACTION_DEADLINE_MS = 15_000;
const AUTH_ACTION_HARD_DEADLINE_MS = 20_000;

export async function signIn(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = signInSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { fieldErrors: fieldErrors(parsed.error), values: formValues(formData) };
  }
  const supabase = await createClient();
  let error;
  try {
    ({ error } = await withDeadline(
      supabase.auth.signInWithPassword({ ...parsed.data, options: { captchaToken: captchaToken(formData) } }),
      AUTH_ACTION_DEADLINE_MS,
      AUTH_ACTION_HARD_DEADLINE_MS,
    ));
  } catch (e) {
    if (isConnectionError(e)) return unavailable(formData);
    throw e;
  }
  if (error) {
    if (isConnectionError(error)) return unavailable(formData);
    if (isCaptchaError(error.code)) return { message: CAPTCHA_FAILED_MESSAGE, values: formValues(formData) };
    // Same message whether the email exists or not, so accounts can't be discovered.
    const unconfirmed = error.code === "email_not_confirmed";
    return {
      message: unconfirmed
        ? "Please confirm your email first. Check your inbox for the link."
        : "That email and password don't match. Try again or reset your password.",
      values: formValues(formData),
    };
  }
  redirect(safeNext(formData.get("next")));
}

/** Plain-language reasons for the common Supabase sign-up errors. */
function signUpErrorMessage(code: string | undefined): string {
  if (isCaptchaError(code)) return CAPTCHA_FAILED_MESSAGE;
  switch (code) {
    case "weak_password": return "Choose a stronger password: at least 10 characters with letters and numbers.";
    case "over_email_send_rate_limit": return "Too many sign-up emails were sent in the last hour. Please wait and try again later.";
    case "email_address_invalid": return "That email address can't be used. Check it, or try a different one.";
    case "user_already_exists": case "email_exists": return "An account with this email already exists. Sign in instead, or reset your password.";
    case "signup_disabled": case "email_provider_disabled": return "New sign-ups are switched off for this app. Ask the owner for an invite link.";
    default: return "We couldn't create your account. Please try again.";
  }
}

export async function signUp(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = signUpSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { fieldErrors: fieldErrors(parsed.error), values: formValues(formData) };
  }
  const supabase = await createClient();
  const origin = siteOrigin();
  let result;
  try {
    result = await withDeadline(
      supabase.auth.signUp({
        email: parsed.data.email,
        password: parsed.data.password,
        options: {
          data: { full_name: parsed.data.fullName },
          captchaToken: captchaToken(formData),
          emailRedirectTo: `${origin}/auth/confirm?next=${encodeURIComponent(safeNext(formData.get("next")))}`,
        },
      }),
      AUTH_ACTION_DEADLINE_MS,
      AUTH_ACTION_HARD_DEADLINE_MS,
    );
  } catch (e) {
    if (isConnectionError(e)) return unavailable(formData);
    throw e;
  }
  const { data, error } = result;
  if (error) {
    if (isConnectionError(error)) return unavailable(formData);
    // The reason only (no email or password), so a failed sign-up can be diagnosed from the server log.
    console.error("sign-up failed", { code: error.code, status: error.status, message: error.message });
    return { message: signUpErrorMessage(error.code), values: formValues(formData) };
  }
  if (data.session) redirect(safeNext(formData.get("next")));
  return {
    ok: true,
    message: `We've sent a confirmation link to ${parsed.data.email}. Open it on this device to finish signing up.`,
  };
}

export async function requestPasswordReset(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = resetRequestSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { fieldErrors: fieldErrors(parsed.error), values: formValues(formData) };
  }
  const supabase = await createClient();
  const origin = siteOrigin();
  let error;
  try {
    ({ error } = await withDeadline(
      supabase.auth.resetPasswordForEmail(parsed.data.email, {
        redirectTo: `${origin}/auth/confirm?next=/reset-password/update`,
        captchaToken: captchaToken(formData),
      }),
      AUTH_ACTION_DEADLINE_MS,
      AUTH_ACTION_HARD_DEADLINE_MS,
    ));
  } catch (e) {
    if (isConnectionError(e)) return unavailable(formData);
    throw e;
  }
  // Not reaching Supabase says nothing about the account, so it can be reported.
  if (isConnectionError(error)) return unavailable(formData);
  // A failed security check says nothing about the account, so it can be reported.
  if (isCaptchaError(error?.code)) return { message: CAPTCHA_FAILED_MESSAGE, values: formValues(formData) };
  // Always the same answer, so this can't be used to check which emails have accounts.
  return {
    ok: true,
    message:
      "If that email has an account, a reset link is on its way. Open it in this same browser. It expires in one hour.",
  };
}

export async function updatePassword(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = newPasswordSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error) };
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    return {
      message:
        error.code === "same_password"
          ? "Choose a password you haven't used here before."
          : "Your reset link may have expired. Request a new one and try again.",
    };
  }
  redirect("/workspaces");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
