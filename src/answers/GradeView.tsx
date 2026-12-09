import type { Grade, RubricArea } from "../../shared/api-types";
import "./answers.css";
import { t } from "../i18n";

const tone = (s: number) => (s >= 7 ? "ok" : s >= 4 ? "mid" : "bad");

export function ScoreRing({ score, size = 72 }: { score: number; size?: number }) {
  const r = 15.9;
  const c = 2 * Math.PI * r;
  return (
    <svg className={`ring ring-${tone(score)}`} width={size} height={size} viewBox="0 0 36 36" role="img" aria-label={t.answers.outOf10(score)}>
      <circle cx="18" cy="18" r={r} className="ring-track" />
      <circle cx="18" cy="18" r={r} className="ring-bar" strokeDasharray={`${(score / 10) * c} ${c}`} transform="rotate(-90 18 18)" />
      <text x="18" y="18" dominantBaseline="central" textAnchor="middle">{score}</text>
    </svg>
  );
}

export const ScorePill = ({ score }: { score?: number }) =>
  score === undefined ? <span className="pill">—</span> : <span className={`pill pill-${tone(score)}`}>{score}/10</span>;

function List({ title, items, kind }: { title: string; items: string[]; kind: string }) {
  if (!items.length) return null;
  return (
    <section className={`gv-list gv-${kind}`}>
      <h4>{title}</h4>
      <ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </section>
  );
}

const AREA: Record<RubricArea, string> = { requirements: t.answers.requirements, data: t.answers.dataModel, api: t.answers.api, architecture: t.answers.architecture, tradeoffs: t.answers.tradeoffs };

export function GradeView({ grade }: { grade: Grade }) {
  return (
    <div className="gv">
      <div className="gv-head">
        <ScoreRing score={grade.score} />
        <div className="gv-lists">
          <List title={t.answers.covered} items={grade.covered} kind="ok" />
          <List title={t.answers.missing} items={grade.missing} kind="mid" />
          <List title={t.answers.mistakes} items={grade.mistakes} kind="bad" />
        </div>
      </div>
      {!!grade.rubric?.length && (
        <ul className="gv-rubric">
          {grade.rubric.map((r, i) => (
            <li key={i}>
              <b>{AREA[r.area]}</b>
              <ScorePill score={r.score} />
              <span>{r.note}</span>
            </li>
          ))}
        </ul>
      )}
      <Stronger grade={grade} />
    </div>
  );
}

/** Stronger answer and corrections, when the attempt has them. */
export function Stronger({ grade }: { grade: Grade }) {
  return (
    <>
      {grade.improved && (
        <section className="gv-improved">
          <h4>{t.answers.strongerAnswer}</h4>
          <p>{grade.improved}</p>
        </section>
      )}
      {!!grade.corrections?.length && (
        <section className="gv-improved gv-fixes">
          <h4>{t.answers.corrections}</h4>
          <ul>
            {grade.corrections.map((x, i) => (
              <li key={i}>
                <span className="gv-quote">"{x.quote}"</span>
                <span aria-hidden="true"> → </span><span className="sr">{t.answers.changeTo}</span>
                <span className="gv-fix">"{x.fix}"</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
