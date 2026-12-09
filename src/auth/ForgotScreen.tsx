import { useState } from "react";
import { href } from "../ui/route";
import { AuthFrame, Field } from "./parts";
import { attempt, authMessage, validEmail } from "./messages";
import { getAuthClient } from "./session";
import { t } from "../i18n";

export function ForgotScreen() {
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy) return;
    setError(""); setSent(false);
    if (!validEmail(email)) return setEmailError(t.auth.enterValidEmail);
    setBusy(true);
    const r = await attempt(async () => (await getAuthClient()).requestPasswordReset({ email: email.trim(), redirectTo: "/#/reset" }));
    setBusy(false);
    // Same answer whether or not the account exists.
    if (r.error === false || (r.error && r.error.status !== 429)) setSent(true);
    else setError(authMessage(r.error, t.auth.couldntSendLink));
  }

  return (
    <AuthFrame title={t.auth.resetPassword}>
      <form className="auth-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label={t.auth.email} type="email" autoComplete="email" inputMode="email" value={email} error={emailError}
          onChange={(e) => { setEmail(e.target.value); setEmailError(""); }} />
        {error && <p className="auth-err" role="alert">{error}</p>}
        {sent && <p className="wa-notice" role="status">{t.auth.linkSent}</p>}
        <button type="submit" className="btn" disabled={busy}>{t.auth.sendLink}</button>
      </form>
      <p className="auth-links">{t.auth.haveAccount} <a href={href.signin()}>{t.auth.signIn}</a></p>
    </AuthFrame>
  );
}
