import { useEffect, useState } from "react";
import { X } from "@phosphor-icons/react";
import type { CheckoutItem, Credits } from "../../shared/api-types";
import { PACKS, PLAN } from "../../shared/pricing";
import { isDemo, isNative, platform } from "../platform";
import { getMe, loadMe, useSession } from "../auth/session";
import { t } from "../i18n";
import { href } from "../ui/route";
import { checkout } from "./api";
import { Dialog } from "./Dialog";
import { live, num, price } from "./format";
import { closeTopUp, useTopUp } from "./topup";

interface Offer { id: string; item: CheckoutItem; price: string }

const WEB: Offer[] = [
  { id: "plan", item: "plan", price: price(PLAN.priceCents) },
  { id: "pack_s", item: "pack_s", price: price(PACKS.pack_s.priceCents) },
  { id: "pack_l", item: "pack_l", price: price(PACKS.pack_l.priceCents) },
];
const label = (o: Offer) => (o.item === "plan" ? t.billing.subscribeMo(o.price) : t.billing.pack(num(PACKS[o.item].credits), o.price));
const purchases = () => import("../native/purchases");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opens on a 402 and from Top up buttons. Web: Stripe Checkout. Native: store purchases via RevenueCat. */
export function TopUpSheet() {
  const up = useTopUp();
  const credits = useSession().me?.credits;
  if (!up.open || !credits || isDemo) return null;
  return <Sheet credits={credits} cost={up.cost} balance={up.balance} />;
}

function Sheet({ credits, cost, balance }: { credits: Credits; cost?: number; balance?: number }) {
  const [offers, setOffers] = useState<Offer[] | null | "failed">(isNative ? null : WEB);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [alert, setAlert] = useState("");
  const [pending, setPending] = useState(false);

  const loadOffers = () => { setOffers(null); purchases().then((p) => p.offerings()).then(setOffers, () => setOffers("failed")); };
  useEffect(() => { if (isNative) loadOffers(); }, []);

  const shown = Array.isArray(offers) ? offers.filter((o) => o.item !== "plan" || !live(credits)) : [];
  const native = isNative && !!busy;

  async function buyWeb(o: Offer) {
    setBusy(o.id); setAlert("");
    try { await checkout(o.item); } catch { setAlert(t.billing.checkoutFailed); setBusy(null); }
  }

  async function buyNative(o: Offer) {
    setBusy(o.id); setAlert(""); setStatus(""); setPending(false);
    try {
      const r = await (await purchases()).purchase(o.id);
      if (r === "pending") setStatus(t.billing.waiting);
      if (r !== "ok") return;
      setStatus(t.billing.adding);
      const start = getMe()?.credits?.total;
      for (let i = 0; i < 15; i++) {
        await sleep(2000);
        await loadMe();
        if (getMe()?.credits?.total !== start) {
          setStatus(o.item === "plan" ? t.billing.subscribed : t.billing.creditsAdded);
          setTimeout(closeTopUp, 1000);
          return;
        }
      }
      setStatus(t.billing.pending);
      setPending(true);
    } catch { setAlert(t.billing.purchaseFailed); } finally { setBusy(null); }
  }

  async function restore() {
    setBusy("restore"); setAlert(""); setStatus("");
    try { const found = await (await purchases()).restore(); await loadMe(); setStatus(found ? t.billing.restored : t.billing.nothingToRestore); }
    catch { setAlert(t.billing.purchaseFailed); } finally { setBusy(null); }
  }

  const short = cost !== undefined;
  return (
    <Dialog sheet onClose={closeTopUp} closable={!native} title={short ? t.billing.notEnough : t.billing.topUp}
      line={short ? t.billing.needs(num(cost), num(balance ?? credits.total)) : t.billing.balance(num(credits.total))}>
      <button type="button" className="iconbtn dialog-close" aria-label={t.common.close} disabled={native} onClick={closeTopUp}><X aria-hidden /></button>
      {offers === null && <p className="wa-notice" aria-busy="true">{t.billing.loading}</p>}
      {offers === "failed" && (
        <div className="row"><p className="wa-notice" role="alert">{t.billing.storeUnavailable}</p><button type="button" className="btn ghost" onClick={loadOffers}>{t.common.retry}</button></div>
      )}
      <div className="topup-opts">
        {shown.map((o, i) => (
          <div key={o.id} className="topup-opt">
            <button type="button" className={i === 0 ? "btn" : "btn ghost"} disabled={!!busy} data-autofocus={i === 0 || undefined}
              onClick={() => (isNative ? buyNative(o) : buyWeb(o))}>
              {busy === o.id ? (isNative ? t.billing.purchasing : t.billing.openingCheckout) : label(o)}
            </button>
            {o.item === "plan" && <small>{t.billing.creditsPerMonth(num(PLAN.credits))}</small>}
          </div>
        ))}
      </div>
      {status && <p className="wa-notice" role="status">{status}</p>}
      {alert && <p className="wa-notice" role="alert">{alert}</p>}
      <div className="row">
        {pending && <button type="button" className="btn ghost" onClick={() => loadMe()}>{t.billing.refresh}</button>}
        <a className="btn quiet" href={href.plans()} onClick={closeTopUp}>{t.billing.plans}</a>
        {isNative && platform === "ios" && (
          <button type="button" className="btn quiet" disabled={!!busy} onClick={restore}>{busy === "restore" ? t.billing.restoring : t.billing.restore}</button>
        )}
      </div>
    </Dialog>
  );
}
