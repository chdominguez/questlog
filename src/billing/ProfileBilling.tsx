import { useEffect, useState } from "react";
import { PLAN } from "../../shared/pricing";
import { isDemo, isNative } from "../platform";
import { loadMe, useSession } from "../auth/session";
import { t } from "../i18n";
import { href } from "../ui/route";
import { portal } from "./api";
import { day, num, price, live } from "./format";
import { openTopUp } from "./topup";
import "./billing.css";

const STORE = { app_store: "App Store", play_store: "Google Play" } as const;

/** Profile: Plan and Credits sections; hidden when billing is off. */
export function ProfileBilling() {
  const c = useSession().me?.credits;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { if (!isDemo) void loadMe(); }, []); // the x-credits-balance header patches only the total
  if (!c || isDemo) return null;
  const s = live(c) ? c.subscription! : null;
  const store = s?.provider === "revenuecat";
  // Web subscribers manage in the Stripe portal (never shown in the native app); store subscribers in the store.
  const canManage = s && (store ? isNative : !isNative);

  async function manage() {
    setBusy(true); setFailed(false);
    try {
      const url = store ? await (await import("../native/purchases")).managementUrl() : (await portal()).url;
      if (!url) throw new Error("no url");
      location.href = url;
    } catch { setFailed(true); setBusy(false); }
  }

  return (
    <>
      <section className="profile-billing">
        <h2>{t.billing.planTitle}</h2>
        {!s && <><p>{t.common.free}</p><a className="btn" href={href.plans()}>{t.billing.subscribe}</a></>}
        {s && (store
          ? <p>Questie · {s.store ? STORE[s.store] : "App Store"}</p>
          : <p>Questie{!isNative && ` · ${t.billing.perMonth(price(PLAN.priceCents))}`}</p>)}
        {s?.status === "past_due" && <p><span className="pill pill-bad">{t.billing.paymentFailed}</span></p>}
        {s?.status === "active" && s.periodEnd && (s.cancelAtPeriodEnd
          ? <p><span className="pill pill-mid">{t.billing.endsOn(day(s.periodEnd))}</span></p>
          : <p>{t.billing.renews(day(s.periodEnd))}</p>)}
        {canManage && (
          <button type="button" className="btn ghost" disabled={busy} onClick={manage}>
            {busy ? t.billing.opening : s.status === "past_due" && !store ? t.billing.updatePayment : t.billing.manage}
          </button>
        )}
        {failed && <p className="wa-notice" role="alert">{t.billing.billingFailed}</p>}
      </section>
      <section className="profile-billing">
        <h2>{t.billing.creditsTitle}</h2>
        <p>{num(c.total)}{(c.plan > 0 || c.planExpiresAt) && ` · ${t.billing.breakdown(num(c.plan), num(c.topup))}`}</p>
        <div className="row">
          <button type="button" className="btn" onClick={() => openTopUp()}>{t.billing.topUp}</button>
          <a className="btn ghost" href={href.credits()}>{t.billing.history}</a>
        </div>
      </section>
    </>
  );
}
