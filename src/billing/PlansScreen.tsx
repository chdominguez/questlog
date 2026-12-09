import { useState } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import type { Action, CheckoutItem } from "../../shared/api-types";
import { PACKS, PLAN } from "../../shared/pricing";
import { isNative } from "../platform";
import { useSession } from "../auth/session";
import { Hud } from "../engine/Hud";
import { t } from "../i18n";
import { NotFound } from "../screens/NotFound";
import { href } from "../ui/route";
import { checkout, portal } from "./api";
import { day, num, price, live } from "./format";
import { openTopUp } from "./topup";
import "../answers/answers.css";
import "../screens/screens.css";
import "./billing.css";

const COST_ROWS: [Action, string][] = [
  ["course_topic", t.billing.costTopic], ["course_files", t.billing.costFiles], ["course_web", t.billing.costWeb],
  ["grade", t.billing.costGrade], ["board_grade", t.billing.costBoard], ["improve", t.billing.strongerAnswer], ["ask", t.billing.question], ["mock", t.billing.mock], ["narration", t.billing.costNarration],
];
const STORE = { app_store: "App Store", play_store: "Google Play" } as const;

export function PlansScreen({ canceled }: { canceled: boolean }) {
  const c = useSession().me?.credits;
  const [busy, setBusy] = useState<CheckoutItem | "portal" | null>(null);
  const [alert, setAlert] = useState("");
  if (!c) return <NotFound />;
  const s = live(c) ? c.subscription! : null;
  const stripe = s?.provider === "stripe";

  async function buy(item: CheckoutItem) {
    if (isNative) return openTopUp(); // store purchases only
    setBusy(item); setAlert("");
    try { await checkout(item); } catch { setAlert(t.billing.checkoutFailed); setBusy(null); }
  }
  async function manage() {
    setBusy("portal"); setAlert("");
    try { location.href = (await portal()).url; } catch { setAlert(t.billing.billingFailed); setBusy(null); }
  }
  const btn = (item: CheckoutItem, text: string, cls = "btn") => (
    <button type="button" className={cls} disabled={!!busy} onClick={() => buy(item)}>{busy === item ? t.billing.openingCheckout : text}</button>
  );
  const manageBtn = (text: string, cls: string) => stripe && !isNative && (
    <button type="button" className={cls} disabled={!!busy} onClick={manage}>{busy === "portal" ? t.billing.opening : text}</button>
  );

  return (
    <>
      <Hud />
      <div className="scr">
        <div className="scr-head">
          <a className="back" href={href.profile()} aria-label={t.common.back}><ArrowLeft aria-hidden /></a>
          <h1>{t.billing.plansTitle}</h1>
        </div>
        {canceled && <p className="wa-notice" role="status">{t.billing.checkoutCanceled}</p>}
        {alert && <p className="wa-notice" role="alert">{alert}</p>}
        {c.notice && <p className="card">{c.notice}</p>}
        <div className="plans">
          <section className="card plan-card">
            <h2>{t.common.free}</h2>
            {!isNative && <p className="plan-price">{t.billing.freePrice}</p>}
            <ul><li>{t.billing.freeLibrary}</li><li>{t.billing.freeGames}</li><li>{t.billing.freeAi}</li></ul>
            {!s && <button type="button" className="btn ghost" disabled>{t.billing.currentPlan}</button>}
          </section>
          <section className="card plan-card">
            <h2>Questie</h2>
            {!isNative && <p className="plan-price">{t.billing.perMonth(price(PLAN.priceCents))}</p>}
            <p>{t.billing.creditsPerMonth(num(PLAN.credits))}</p>
            <ul><li>{t.billing.proEverything}</li><li>{t.billing.proCourses}</li><li>{t.billing.proGrading}</li><li>{t.billing.proNarrated}</li></ul>
            {!s && btn("plan", t.billing.subscribe)}
            {s?.status === "past_due" && <><span className="pill pill-bad">{t.billing.paymentFailed}</span>{manageBtn(t.billing.updatePayment, "btn")}</>}
            {s?.status === "active" && (
              <div className="row">
                {s.cancelAtPeriodEnd && s.periodEnd
                  ? <span className="pill pill-mid">{t.billing.endsOn(day(s.periodEnd))}</span>
                  : <button type="button" className="btn ghost" disabled>{t.billing.currentPlan}</button>}
                {s.store && <span className="tag">{STORE[s.store]}</span>}
                {manageBtn(t.billing.manage, "btn ghost")}
              </div>
            )}
          </section>
        </div>
        {!isNative && <p className="plans-note">{t.billing.vat}</p>}

        <h2>{t.billing.topUps}</h2>
        <div className="plans">
          {(Object.keys(PACKS) as (keyof typeof PACKS)[]).map((k) => (
            <section key={k} className="card plan-card">
              <p className="row"><b>{t.billing.credits(num(PACKS[k].credits))}</b>{!isNative && <span>{price(PACKS[k].priceCents)}</span>}</p>
              {btn(k, t.billing.buy, "btn ghost")}
            </section>
          ))}
        </div>
        <p className="plans-note">{t.billing.neverExpire}</p>

        <h2>{t.billing.creditCosts}</h2>
        <div className="tbl">
          <table>
            <tbody>{COST_ROWS.map(([a, text]) => <tr key={a}><td>{text}</td><td className="delta">{num(c.costs[a])}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="plans-note">{t.billing.resetNote}</p>
      </div>
    </>
  );
}
