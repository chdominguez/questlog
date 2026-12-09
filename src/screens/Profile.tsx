import { useEffect, useState, type ChangeEvent } from "react";
import { isNative } from "../platform";
import { ArrowLeft } from "@phosphor-icons/react";
import type { Profile, Reminder } from "../../shared/api-types";
import { ApiError, deleteReminder, getMe, getProfile, listReminders, saveProfile, saveReminder } from "../answers/api";
import { visibleTo } from "../course/registry";
import { enablePush, pushState, timeZone, type PushState } from "../engine/push";
import { useProgress } from "../engine/store";
import { Hud } from "../engine/Hud";
import { href } from "../ui/route";
import { ProfileBilling } from "../billing/ProfileBilling";
import { AdminLink } from "../library/AdminLink";
import { AccountSection } from "../auth/AccountSection";
import { LANGS, lang, setLang, t, type Lang } from "../i18n";
import "../answers/answers.css";
import "./screens.css";
import "./profile.css";

const FIELDS = [
  ["name", t.screens.profile.name, 100], ["title", t.screens.profile.jobTitle, 100], ["location", t.screens.profile.location, 100], ["link", t.screens.profile.link, 300],
] as const;

function Reminders({ user }: { user: string }) {
  const [state, setState] = useState<PushState | null>(null);
  const [mine, setMine] = useState<Record<string, Reminder>>({});
  const [failed, setFailed] = useState(false);
  const completed = useProgress().completed;

  useEffect(() => {
    pushState().then(setState);
    listReminders().then((rs) => setMine(Object.fromEntries(rs.map((r) => [r.courseId, r]))), () => {});
  }, []);

  async function enable() {
    try { setState(await enablePush()); setFailed(false); } catch { setFailed(true); }
  }
  async function set(id: string, title: string, time: string) {
    if (!time) {
      setMine(({ [id]: _, ...rest }) => rest);
      await deleteReminder(id).catch(() => setFailed(true));
      return;
    }
    const r = { courseId: id, title, time, tz: timeZone() };
    setMine((m) => ({ ...m, [id]: r }));
    await saveReminder(r).catch(() => setFailed(true));
  }

  if (!state || state === "unsupported") return null;
  return (
    <section className="profile-reminders">
      <h2>{t.screens.profile.reminders}</h2>
      {state === "install" && <p className="wa-notice">{t.screens.profile.install}</p>}
      {state === "denied" && <p className="wa-notice">{t.screens.profile.blocked}</p>}
      {state === "denied" && isNative && (
        <button type="button" className="btn quiet" onClick={() => { void import("../native/index").then((n) => n.openSettings()).catch(() => {}); }}>{t.screens.profile.openSettings}</button>
      )}
      {state === "off" && <button type="button" className="btn" onClick={enable}>{t.screens.profile.enable}</button>}
      {failed && <p className="wa-notice" role="alert">{t.common.couldntSave}</p>}
      {state === "on" && visibleTo(user).filter((c) => !completed.includes(c.id)).map((c) => (
        <div key={c.id} className="profile-reminder">
          {/* button outside the label: a tap inside the label reopens the time picker on iOS */}
          <label className="profile-field">{c.title}
            <input type="time" className="scr-input" value={mine[c.id]?.time ?? ""} onChange={(e) => set(c.id, c.title, e.target.value)} />
          </label>
          {mine[c.id] && <button type="button" className="btn ghost" onClick={() => set(c.id, c.title, "")}>{t.common.remove}</button>}
        </div>
      ))}
    </section>
  );
}

export function ProfileScreen() {
  const [email, setEmail] = useState("");
  const [form, setForm] = useState<Profile | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    Promise.all([getMe(), getProfile()]).then(([me, p]) => {
      setEmail(me.email);
      setForm({ ...p, name: p.name || me.name || "" }); // account name until the user sets their own
    }, () => setError(true));
  }, []);

  const edit = (k: keyof Profile) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm((f) => f && { ...f, [k]: e.target.value });
    setNotice("");
  };

  async function save() {
    if (!form || busy) return;
    setBusy(true);
    try { setForm(await saveProfile(form)); setNotice(t.common.saved); }
    catch (e) { setNotice(e instanceof ApiError && e.status === 400 ? e.message : t.common.couldntSave); }
    finally { setBusy(false); }
  }

  return (
    <>
    <Hud />
    <div className="scr">
      <div className="scr-head">
        <a className="back" href={href.home()} aria-label={t.common.home}><ArrowLeft aria-hidden /></a>
        <h1>{t.screens.profile.title}</h1>
      </div>
      {error && <p className="scr-empty" role="alert">{t.screens.profile.couldntLoad}</p>}
      {form && (
        <form className="profile-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <label className="profile-field">{t.screens.profile.email}<input className="scr-input" value={email} readOnly /></label>
          {FIELDS.map(([k, label, max]) => (
            <label key={k} className="profile-field">{label}
              <input className="scr-input" maxLength={max} value={form[k]} onChange={edit(k)} />
            </label>
          ))}
          <label className="profile-field">{t.screens.profile.bio}
            <textarea className="scr-input profile-bio" maxLength={2000} value={form.bio} onChange={edit("bio")} />
          </label>
          {notice && <p className="wa-notice" role="status">{notice}</p>}
          <div className="wa-actions"><button type="submit" className="btn" disabled={busy}>{t.common.save}</button></div>
        </form>
      )}
      <ProfileBilling />
      {email && <Reminders user={email} />}
      <section className="profile-reminders">
        <label className="profile-field">{t.common.language}
          <select className="scr-input" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
            {Object.entries(LANGS).map(([k, name]) => <option key={k} value={k}>{name}</option>)}
          </select>
        </label>
      </section>
      <AdminLink />
      <AccountSection />
    </div>
    </>
  );
}
