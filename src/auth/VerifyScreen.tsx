import { useState } from "react";
import { href } from "../ui/route";
import { AuthFrame, useCooldown } from "./parts";
import { signupDraft } from "./SignUpScreen";
import { attempt, authMessage } from "./messages";
import { getAuthClient } from "./session";
import { t } from "../i18n";

export function VerifyScreen({ next }: { next?: string }) {
  const [{ email }] = useState(signupDraft);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const wait = useCooldown();

  async function resend() {
    setStatus(""); setError("");
    const r = await attempt(async () => (await getAuthClient()).sendVerificationEmail({ email, callbackURL: `/${next ?? href.welcome()}` }));
    if (r.error !== false) return setError(authMessage(r.error, t.auth.couldntSendEmail));
    wait.start();
    setStatus(t.auth.emailSent);
  }

  return (
    <AuthFrame title={t.auth.checkEmail}>
      {email && <p>{email}</p>}
      {error && <p className="auth-err" role="alert">{error}</p>}
      {status && <p className="wa-notice" role="status">{status}</p>}
      <div className="auth-row">
        {email && (
          <button type="button" className="btn ghost" disabled={wait.left > 0} onClick={() => void resend()}>
            {wait.left > 0 ? t.auth.resendIn(wait.label) : t.auth.resendEmail}
          </button>
        )}
        <a className="btn quiet" href={href.signup(next)}>{t.auth.changeEmail}</a>
      </div>
    </AuthFrame>
  );
}
