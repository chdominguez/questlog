import { t } from "../i18n";

/** A Better Auth client error, or null when the request never reached the server. */
export type AuthError = { code?: string; status?: number } | null;

/** One-line message for a failed auth call (UX 2); `fallback` when nothing more specific fits. */
export function authMessage(e: AuthError, fallback: string): string {
  if (!e || !e.status) return t.auth.couldntConnect;
  if (e.status === 429) return t.auth.tooManyAttempts;
  switch (e.code) {
    case "INVALID_EMAIL_OR_PASSWORD": return t.auth.wrongCredentials;
    case "EMAIL_NOT_VERIFIED": return t.auth.emailNotVerified;
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL": return t.auth.emailTaken;
    case "PASSWORD_TOO_SHORT": return t.auth.passwordShort;
    case "INVALID_EMAIL": return t.auth.enterValidEmail;
    case "INVALID_TOKEN":
    case "TOKEN_EXPIRED": return t.auth.linkExpired;
    case "SESSION_EXPIRED": return t.auth.signInAgain;
    default: return fallback;
  }
}

/** Runs a Better Auth client call; a thrown fetch (offline) becomes a null error. */
export async function attempt<T>(fn: () => Promise<{ data: T | null; error: AuthError | { code?: string; status: number } }>): Promise<{ data: T | null; error: AuthError | false }> {
  try {
    const { data, error } = await fn();
    return { data, error: error ? { code: error.code, status: error.status } : false };
  } catch {
    return { data: null, error: null };
  }
}

/** `?error=` that Better Auth appends to a callback URL (before the hash); read once, then removed from the address bar. */
export function takeUrlError(): string | null {
  const u = new URL(location.href);
  const e = u.searchParams.get("error");
  if (e === null) return null;
  u.searchParams.delete("error");
  history.replaceState(null, "", u.toString());
  return e;
}

export const validEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
export const PASSWORD_MIN = 8;

const FLASH = "ql.flash";
/** One status line carried to the next screen (e.g. "Account deleted" on sign-in). */
export function flash(msg?: string): string | null {
  try {
    if (msg !== undefined) { sessionStorage.setItem(FLASH, msg); return msg; }
    const m = sessionStorage.getItem(FLASH);
    sessionStorage.removeItem(FLASH);
    return m;
  } catch { return null; }
}
