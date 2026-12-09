import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import type { Course } from "../course/registry";
import { href } from "../ui/route";
import { Md } from "../ui/Md";
import { play } from "../audio/sfx";
import { Snippet } from "./Snippet";
import { runInWorker } from "./runInWorker";
import type { TestResult } from "./runner";
import { Hud } from "../engine/Hud";
import "../screens/screens.css";
import "./kata.css";
import { t } from "../i18n";

const Editor = lazy(() => import("./Editor"));

const draftKey = (id: string) => `ql.kata.draft.${id}`;
const solvedKey = (id: string) => `ql.kata.solved.${id}`;
const load = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const store = (k: string, v: string | null) => {
  try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage blocked */ }
};

type Tab = "tests" | "console";

type Props = { course: Course; kataId: string; onSolved?: (firstTry: boolean) => void };

// Keyed so switching katas resets all state.
export function KataScreen(props: Props) {
  return <Kata key={props.kataId} {...props} />;
}

function Kata({ course, kataId, onSolved }: Props) {
  const kata = course.katas[kataId];
  const standalone = !onSolved;
  const [code, setCode] = useState(() => load(draftKey(kataId)) ?? kata?.starter ?? "");
  const [results, setResults] = useState<TestResult[] | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [running, setRunning] = useState(false);
  const [tab, setTab] = useState<Tab>("tests");
  const [solved, setSolved] = useState(() => load(solvedKey(kataId)) === "1");
  const [askSolution, setAskSolution] = useState(false);
  const [showSolution, setShowSolution] = useState(false);
  const failedSubmit = useRef(false);
  const reported = useRef(false);

  useEffect(() => {
    if (kata) store(draftKey(kataId), code === kata.starter ? null : code);
  }, [code, kataId, kata]);

  if (!kata) {
    return (
      <div className="kata">
        <a className="btn quiet kata-back" href={href.map(course.id)}><ArrowLeft aria-hidden />{t.code.map}</a>
        <div className="card">{t.code.kataNotFound}</div>
      </div>
    );
  }

  const run = async (submit: boolean) => {
    if (running) return;
    if (submit) play("submit");
    setRunning(true);
    const r = await runInWorker(code, submit ? [...kata.tests, ...kata.hidden] : kata.tests, kata.lang);
    setRunning(false);
    setResults(r);
    setSubmitted(submit);
    const allPass = r.every((x) => x.pass);
    play(allPass ? "ok" : "bad");
    if (!submit) return;
    if (!allPass) { failedSubmit.current = true; return; }
    setSolved(true);
    store(solvedKey(kataId), "1");
    if (!reported.current) {
      reported.current = true;
      onSolved?.(!failedSubmit.current && !showSolution);
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      void run(false);
    }
  };

  const py = kata.lang === "python";
  const passed = results?.filter((r) => r.pass).length ?? 0;
  const logs = results?.filter((r) => r.logs.length) ?? [];
  const allPass = !!results && passed === results.length;

  return (
    <>
    {standalone && <Hud />}
    <div className="kata" onKeyDownCapture={onKey}>
      {standalone && <a className="back kata-back" href={href.map(course.id)} aria-label={t.code.map}><ArrowLeft aria-hidden /></a>}
      <div className="kata-grid">
        <section className="kata-left card">
          <header className="kata-head">
            <h2>{kata.title}</h2>
            <span className={`kata-diff d-${kata.difficulty}`}>
              {t.code.difficulty[kata.difficulty]}
            </span>
          </header>
          <Md text={kata.statement} />
          <h3 className="kata-h3">{t.code.examples}</h3>
          {kata.examples.map((ex, i) => (
            <div className="kata-ex" key={i}>
              <div><span className="kata-k">{t.code.input}</span><code>{ex.input}</code></div>
              <div><span className="kata-k">{t.code.output}</span><code>{ex.output}</code></div>
              {ex.note && <div className="kata-note"><Md text={ex.note} inline /></div>}
            </div>
          ))}
          {solved && (
            <div className="kata-cx">
              <h3 className="kata-h3">{t.code.complexity}</h3>
              <Md text={kata.complexity} />
            </div>
          )}
        </section>

        <section className="kata-right">
          <div className="kata-editor">
            <Suspense fallback={<pre className="kata-editor-fallback">{code}</pre>}>
              <Editor key={kataId} path={`file:///kata/${kataId}.${py ? "py" : "ts"}`} value={code} onChange={setCode} language={py ? "python" : "typescript"} />
            </Suspense>
          </div>

          <div className="kata-actions">
            <button type="button" className="btn ghost" onClick={() => run(false)} disabled={running} aria-keyshortcuts="Control+Enter Meta+Enter">
              {t.code.run}
            </button>
            <button type="button" className="btn" onClick={() => run(true)} disabled={running}>{t.code.submit}</button>
            <span className="kata-spacer" />
            <button type="button" className="btn ghost" onClick={() => { setCode(kata.starter); setResults(null); }} disabled={running}>
              {t.code.reset}
            </button>
            {!showSolution && !askSolution && (
              <button type="button" className="btn ghost" onClick={() => setAskSolution(true)}>{t.code.showSolution}</button>
            )}
            {askSolution && (
              <span className="kata-confirm" role="group" aria-label={t.code.showSolutionQ}>
                <span>{t.code.showSolutionQ}</span>
                <button type="button" className="btn ghost" onClick={() => { setShowSolution(true); setAskSolution(false); }}>{t.code.show}</button>
                <button type="button" className="btn ghost" onClick={() => setAskSolution(false)}>{t.code.cancel}</button>
              </span>
            )}
          </div>

          <div className="kata-out card">
            <div className="kata-tabs" role="tablist">
              <button type="button" role="tab" id="kt-tests" aria-controls="kp-tests" aria-selected={tab === "tests"} onClick={() => setTab("tests")}>
                {t.code.tests}
              </button>
              <button type="button" role="tab" id="kt-console" aria-controls="kp-console" aria-selected={tab === "console"} onClick={() => setTab("console")}>
                {t.code.console}
              </button>
              {results && (
                <span className={`kata-score ${allPass ? "ok" : "bad"}`} role="status">
                  {allPass && submitted ? t.code.solved : `${passed}/${results.length}`}
                </span>
              )}
            </div>

            {tab === "tests" && (
              <div role="tabpanel" id="kp-tests" aria-labelledby="kt-tests" aria-busy={running} className="kata-panel">
                {(results ?? kata.tests.map((t) => ({ name: t.name, pending: true } as const))).map((r, i) => (
                  <TestRow key={i} r={r} />
                ))}
              </div>
            )}
            {tab === "console" && (
              <div role="tabpanel" id="kp-console" aria-labelledby="kt-console" className="kata-panel">
                {logs.length === 0 && <p className="kata-muted">{t.code.noOutput}</p>}
                {logs.map((r, i) => (
                  <div key={i} className="kata-log">
                    <div className="kata-k">{r.name}</div>
                    <pre>{r.logs.join("\n")}</pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {showSolution && (
        <section className="kata-solution">
          <Snippet lang={py ? "python" : "ts"} src={kata.solution} title={t.code.solution} />
        </section>
      )}
    </div>
    </>
  );
}

function TestRow({ r }: { r: TestResult | { name: string; pending: true } }) {
  if ("pending" in r) {
    return <div className="kata-test"><span className="kata-dot" aria-hidden="true" /><span>{r.name}</span></div>;
  }
  return (
    <div className={`kata-test ${r.pass ? "ok" : "bad"}`}>
      <span className="kata-dot" aria-hidden="true" />
      <span className="kata-test-name">
        <span className="sr">{r.pass ? t.code.pass : t.code.fail}</span>
        {r.name}
      </span>
      {!r.pass && (
        <div className="kata-test-detail">
          {r.error ? (
            <pre className="kata-err">{r.error}</pre>
          ) : (
            <>
              <div><span className="kata-k">{t.code.got}</span><code>{r.got}</code></div>
              <div><span className="kata-k">{t.code.expected}</span><code>{r.expected}</code></div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
