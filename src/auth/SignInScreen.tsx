import { useEffect, useRef, useState } from "react";
import { go, href } from "../ui/route";
import { getAuthClient, loadMe } from "./session";
import { AuthFrame, Field, Legal, PasswordField, SocialButtons, lastProvider, useMethods } from "./parts";
import { attempt, authMessage, flash, takeUrlError, validEmail } from "./messages";
import { t } from "../i18n";

/** What a `?error=` from a provider or an email link means on this screen. */
function urlMessage(code: string): string {
  const c = code.toLowerCase();
  if (c === "access_denied" || c === "user_cancelled_authorize") return ""; // provider canceled
  if (c === "invalid_token" || c === "token_expired" || c === "expired_token") return t.auth.linkExpired;
  if (c === "account_not_linked") return t.auth.usePassword;
  return t.auth.providerFailed(lastProvider());
}

export function SignInScreen({ next }: { next?: string }) {
  const methods = useMethods();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [emailError, setEmailError] = useState("");
  const pass = useRef<HTMLInputElement>(null);
  const mail = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const e = takeUrlError();
    if (e) setError(urlMessage(e));
    const f = flash();
    if (f) setStatus(f);
  }, []);

  async function submit() {
    if (busy) return;
    setError(""); setStatus(""); setEmailError("");
    if (!validEmail(email)) { setEmailError(t.auth.enterValidEmail); mail.current?.focus(); return; }
    setBusy(true);
    const r = await attempt(async () => (await getAuthClient()).signIn.email({ email: email.trim(), password }));
    if (r.error !== false) {
      setBusy(false);
      setError(authMessage(r.error, t.auth.couldntSignIn));
      pass.current?.focus();
      return;
    }
    await loadMe();
    go(next ?? "#/");
  }

  async function resend() {
    if (!validEmail(email)) return setEmailError(t.auth.enterValidEmail);
    const r = await attempt(async () => (await getAuthClient()).sendVerificationEmail({ email: email.trim(), callbackURL: "/#/welcome" }));
    if (r.error !== false) return setError(authMessage(r.error, t.auth.couldntSendEmail));
    setError(""); setStatus(t.auth.emailSent);
  }

  async function magic() {
    setEmailError(""); setError(""); setStatus("");
    if (!validEmail(email)) return setEmailError(t.auth.enterValidEmail);
    const r = await attempt(async () => (await getAuthClient()).signIn.magicLink({ email: email.trim(), callbackURL: `/${next ?? "#/"}`, newUserCallbackURL: "/#/welcome", errorCallbackURL: "/#/signin" }));
    if (r.error !== false) return setError(authMessage(r.error, t.auth.couldntSendLink));
    setStatus(t.auth.linkSent);
  }

  const unverified = error === t.auth.emailNotVerified || error === t.auth.linkExpired;
  return (
    <AuthFrame title={t.auth.signIn}>
      <SocialButtons next={next} onError={setError} />
      <form className="auth-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label={t.auth.email} type="email" autoComplete="email" inputMode="email" inputRef={mail} value={email} error={emailError}
          onChange={(e) => { setEmail(e.target.value); setEmailError(""); }} />
        <PasswordField label={t.auth.password} autoComplete="current-password" enterKeyHint="go" inputRef={pass} value={password}
          onChange={(e) => setPassword(e.target.value)} />
        {error && <p className="auth-err" role="alert">{error}</p>}
        {unverified && <button type="button" className="btn quiet" onClick={() => void resend()}>{t.auth.resendEmail}</button>}
        {status && <p className="wa-notice" role="status">{status}</p>}
        <button type="submit" className="btn" disabled={busy}>{busy ? t.auth.signingIn : t.auth.signIn}</button>
        {methods?.magicLink && <button type="button" className="btn quiet" onClick={() => void magic()}>{t.auth.emailMeLink}</button>}
      </form>
      <div className="auth-links">
        <a href={href.forgot()}>{t.auth.forgotPassword}</a>
        <a href={href.signup(next)}>{t.auth.createAccount}</a>
      </div>
      <Legal />
    </AuthFrame>
  );
}
