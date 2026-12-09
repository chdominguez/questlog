import { useState } from "react";
import { href } from "../ui/route";
import { AuthFrame, PasswordField } from "./parts";
import { attempt, authMessage, flash, PASSWORD_MIN, takeUrlError } from "./messages";
import { getAuthClient } from "./session";
import { t } from "../i18n";

/** The token comes from location.search (Better Auth appends ?token=), else the hash query. */
export function ResetScreen({ token: hashToken }: { token?: string }) {
  const [token] = useState(() => new URLSearchParams(location.search).get("token") ?? hashToken ?? "");
  const [expired, setExpired] = useState(() => !!takeUrlError() || !token);
  const [password, setPassword] = useState("");
  const [fieldError, setFieldError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy) return;
    setError("");
    if (password.length < PASSWORD_MIN) return setFieldError(t.auth.passwordShort);
    setBusy(true);
    const r = await attempt(async () => (await getAuthClient()).resetPassword({ newPassword: password, token }));
    setBusy(false);
    if (r.error !== false) {
      const msg = authMessage(r.error, t.auth.couldntSavePassword);
      return msg === t.auth.linkExpired ? setExpired(true) : setError(msg);
    }
    // Reset does not sign in. Replacing the URL also drops ?token= from the address bar.
    flash(t.auth.passwordSaved);
    location.replace(`${location.pathname}${href.signin()}`);
  }

  return (
    <AuthFrame title={t.auth.newPassword}>
      {expired ? (
        <>
          <p className="auth-err" role="alert">{t.auth.linkExpired}</p>
          <a className="btn" href={href.forgot()}>{t.auth.sendNewLink}</a>
        </>
      ) : (
        <form className="auth-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <PasswordField label={t.auth.password} autoComplete="new-password" hint={t.auth.passwordHint} value={password} error={fieldError}
            onChange={(e) => { setPassword(e.target.value); setFieldError(""); }} />
          {error && <p className="auth-err" role="alert">{error}</p>}
          <button type="submit" className="btn" disabled={busy}>{t.auth.savePassword}</button>
        </form>
      )}
    </AuthFrame>
  );
}
