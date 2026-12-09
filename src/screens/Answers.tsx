import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import type { SavedAnswer } from "../../shared/api-types";
import { CHALLENGES, courseOf, type Course } from "../course/registry";
import { href } from "../ui/route";

import { Md, summaryLine } from "../ui/Md";
import { ApiError, getBoard, listAnswers } from "../answers/api";
import type { Elements } from "../answers/boardScene";
import { toMarkdown } from "../../shared/export";
import { groupAnswers, scoreOf } from "../../shared/group";
import { GradeView, ScorePill } from "../answers/GradeView";
import { fmtDate, SOURCE_LABEL } from "../answers/text";
import { Hud } from "../engine/Hud";
import "../answers/answers.css";
import "./screens.css";
import { locale, t } from "../i18n";

const Board = lazy(() => import("../answers/Board"));

/** The saved board of one attempt, fetched on demand; nothing when the attempt has none. */
function SavedBoard({ id }: { id: string }) {
  const [state, setState] = useState<"idle" | "loading" | "failed" | "none" | Elements>("idle");
  if (state === "none") return null;
  if (typeof state === "object") return <div className="wab"><Suspense fallback={null}><Board initial={state} readOnly /></Suspense></div>;
  const show = () => {
    setState("loading");
    getBoard(id).then((b) => setState(b.elements), (e) => setState(e instanceof ApiError && e.status === 404 ? "none" : "failed"));
  };
  return (
    <>
      <button type="button" className="btn ghost" disabled={state === "loading"} onClick={show}>{t.screens.answers.showBoard}</button>
      {state === "failed" && <p className="wa-error" role="alert">{t.screens.answers.couldntLoadBoard}</p>}
    </>
  );
}

const isBoard = (id: string) => { const c = CHALLENGES[id]; return c?.type === "written" && !!c.board; };

// Built here, not by GET /api/export, so it gets level titles and local time.
function download(all: SavedAnswer[], levels: { id: string; title: string }[]) {
  const md = toMarkdown(all, levels, (iso) => new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown;charset=utf-8" }));
  a.download = "answers.md";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function AnswersScreen({ course }: { course: Course }) {
  const levels = useMemo(() => course.levels.map((l) => ({ id: l.id, title: l.title })), [course]);
  const [all, setAll] = useState<SavedAnswer[] | null>(null);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState("");

  useEffect(() => { listAnswers().then((xs) => setAll(xs.filter((a) => courseOf(a.challengeId) === course.id)), () => setError(true)); }, [course.id]);
  const groups = useMemo(() => groupAnswers(all ?? [], levels, filter), [all, levels, filter]);

  return (
    <>
    <Hud />
    <div className="scr">
      <div className="scr-head">
        <a className="back" href={href.map(course.id)} aria-label={course.title}><ArrowLeft aria-hidden /></a>
        <h1>{t.screens.answers.title}</h1>
        <button type="button" className="btn ghost" disabled={!all?.length} onClick={() => all && download(all, levels)}>{t.screens.answers.exportMd}</button>
      </div>
      <input className="scr-input" type="search" placeholder={t.screens.answers.filter} aria-label={t.screens.answers.filter} value={filter} onChange={(e) => setFilter(e.target.value)} />
      {error && <p className="scr-empty" role="alert">{t.screens.answers.couldntLoad}</p>}
      {all && groups.length === 0 && <p className="scr-empty">{t.screens.answers.none}</p>}
      {groups.map((l) => (
        <section key={l.levelId} className="ans-level">
          <h2>{l.title}</h2>
          {l.challenges.map((ch) => (
            <details key={ch.challengeId} className="ans-ch">
              <summary>
                <Md text={summaryLine(ch.prompt)} inline />
                <span className="ans-count">{ch.attempts.length}×</span>
                <ScorePill score={ch.best} />
              </summary>
              <div className="ans-body">
                {ch.attempts.map((a) => (
                  <details key={a.id} className="ans-try">
                    <summary>
                      <span>{fmtDate(a.createdAt)}</span>
                      <span>{SOURCE_LABEL[a.source]}</span>
                      <ScorePill score={scoreOf(a)} />
                    </summary>
                    <div className="ans-try-body wa">
                      <p>{a.answer}</p>
                      {isBoard(a.challengeId) && <SavedBoard id={a.id} />}
                      {a.grade && <GradeView grade={a.grade} />}
                    </div>
                  </details>
                ))}
              </div>
            </details>
          ))}
        </section>
      ))}
    </div>
    </>
  );
}
