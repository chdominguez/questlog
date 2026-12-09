import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import type { CourseMode, Flag, FlagReason, ReviewQueue, UserCourseMeta } from "../../shared/api-types";
import { CHALLENGES, courseById, levelByKey } from "../course/registry";
import { Hud } from "../engine/Hud";
import { href } from "../ui/route";
import { Dialog } from "./Dialog";
import { approve, getReview, reject, resolveFlag } from "./api";
import "./library.css";
import { locale, t } from "../i18n";

const UNDO_MS = 5000;
const MODE: Record<CourseMode, string> = t.library.mode;
const REASON: Record<FlagReason, string> = t.library.reason;
const day = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "short" });

/** Level title of a flagged item: a challenge id or "<level key>#<card>". */
const itemTitle = (f: Flag) => {
  if (!f.itemId) return null;
  const level = f.itemId.includes("#") ? f.itemId.slice(0, f.itemId.lastIndexOf("#")) : CHALLENGES[f.itemId]?.levelId;
  return (level && levelByKey(level)?.title) ?? f.itemId;
};

export function QueueScreen() {
  const [queue, setQueue] = useState<ReviewQueue | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<"pending" | "reports">("pending");
  const [error, setError] = useState(false);
  const [rejecting, setRejecting] = useState<UserCourseMeta | null>(null);
  // Approvals wait UNDO_MS before the request; leaving the screen sends them at once.
  const timers = useRef(new Map<string, { m: UserCourseMeta; t: ReturnType<typeof setTimeout> }>());
  const [held, setHeld] = useState<UserCourseMeta[]>([]);

  const load = useCallback(() => {
    setFailed(false);
    getReview().then(setQueue, () => setFailed(true));
  }, []);
  useEffect(load, [load]);
  useEffect(() => () => { for (const { m, t } of timers.current.values()) { clearTimeout(t); approve(m).catch(() => {}); } }, []);

  const drop = (id: string) => setQueue((q) => q && { ...q, pending: q.pending.filter((m) => m.id !== id) });
  const restore = (m: UserCourseMeta) => setQueue((q) => q && { ...q, pending: [m, ...q.pending.filter((x) => x.id !== m.id)] });

  const startApprove = (m: UserCourseMeta) => {
    setError(false);
    drop(m.id);
    setHeld((h) => [...h, m]);
    timers.current.set(m.id, { m, t: setTimeout(() => {
      timers.current.delete(m.id);
      setHeld((h) => h.filter((x) => x.id !== m.id));
      approve(m).catch(() => { restore(m); setError(true); });
    }, UNDO_MS) });
  };
  const undo = (m: UserCourseMeta) => {
    clearTimeout(timers.current.get(m.id)?.t);
    timers.current.delete(m.id);
    setHeld((h) => h.filter((x) => x.id !== m.id));
    restore(m);
  };
  const dismiss = (f: Flag) => {
    setError(false);
    resolveFlag(f.id).then(
      () => setQueue((q) => q && { ...q, flags: q.flags.filter((x) => x.id !== f.id) }),
      () => setError(true));
  };

  return (
    <>
      <Hud />
      <div className="scr">
        <div className="scr-head">
          <a className="back" href={href.profile()} aria-label={t.library.profile}><ArrowLeft aria-hidden /></a>
          <h1>{t.library.reviewQueue}</h1>
        </div>
        {failed && <p className="scr-empty" role="alert">{t.library.couldntLoadQueue} <button type="button" className="btn ghost" onClick={load}>{t.common.retry}</button></p>}
        {queue && (
          <>
            <div className="lib-tabs">
              <button type="button" className={tab === "pending" ? "btn" : "btn ghost"} aria-pressed={tab === "pending"} onClick={() => setTab("pending")}>{t.library.pending(queue.pending.length)}</button>
              <button type="button" className={tab === "reports" ? "btn" : "btn ghost"} aria-pressed={tab === "reports"} onClick={() => setTab("reports")}>{t.library.reports(queue.flags.length)}</button>
            </div>
            <div role="status">
              {held.map((m) => <p key={m.id} className="wa-notice">{t.library.approved(m.title)} <button type="button" className="btn quiet" onClick={() => undo(m)}>{t.library.undo}</button></p>)}
            </div>
            {error && <p className="wa-error" role="alert">{t.library.couldntUpdate}</p>}
            {tab === "pending" && (queue.pending.length ? (
              <ul className="lib-list">
                {queue.pending.map((m) => (
                  <li key={m.id} className="card lib-row">
                    <div className="lib-row-head"><b>{m.title}</b><span className="tag">{MODE[m.mode]}</span></div>
                    <span className="lib-meta">{m.author} · {day(m.updatedAt)} · {t.library.levels(m.levels)}{m.mode === "web" ? ` · ${t.library.sources(m.sources)}` : ""}</span>
                    <div className="wa-actions">
                      <a className="btn ghost" href={href.map(m.id)} target="_blank" rel="noopener">{t.library.open}</a>
                      <button type="button" className="btn" onClick={() => startApprove(m)}>{t.library.approve}</button>
                      <button type="button" className="btn ghost" onClick={() => { setError(false); setRejecting(m); }}>{t.library.reject}</button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="scr-empty">{t.library.queueEmpty}</p>)}
            {tab === "reports" && (queue.flags.length ? (
              <ul className="lib-list">
                {queue.flags.map((f) => (
                  <li key={f.id} className="card lib-row">
                    <div className="lib-row-head">
                      <b>{courseById(f.courseId)?.title ?? f.courseId}{itemTitle(f) ? ` · ${itemTitle(f)}` : ""}</b>
                      <span className="pill">{f.count}</span>
                    </div>
                    <span className="lib-meta">{REASON[f.reason]} · {day(f.createdAt)}</span>
                    {f.text && <p>{f.text}</p>}
                    <div className="wa-actions">
                      <a className="btn ghost" href={href.map(f.courseId)} target="_blank" rel="noopener">{t.library.open}</a>
                      <button type="button" className="btn ghost" onClick={() => dismiss(f)}>{t.library.dismiss}</button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="scr-empty">{t.library.noReports}</p>)}
          </>
        )}
      </div>
      {rejecting && <RejectDialog course={rejecting} onClose={() => setRejecting(null)} onDone={() => { drop(rejecting.id); setRejecting(null); }} />}
    </>
  );
}

function RejectDialog({ course, onClose, onDone }: { course: UserCourseMeta; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const send = async () => {
    setBusy(true); setError(false);
    try { await reject(course, note.trim()); onDone(); } catch { setError(true); setBusy(false); }
  };
  return (
    <Dialog title={t.library.rejectTitle} onClose={onClose}>
      <form className="lib-stack" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <label className="lib-field">{t.library.reasonLabel}
          <textarea className="scr-input" required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && <p className="wa-error" role="alert">{t.library.couldntUpdate}</p>}
        <div className="wa-actions lib-end">
          <button type="button" className="btn ghost" onClick={onClose}>{t.common.cancel}</button>
          <button type="submit" className="btn" disabled={!note.trim() || busy}>{t.library.reject}</button>
        </div>
      </form>
    </Dialog>
  );
}
