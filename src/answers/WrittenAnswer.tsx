import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Microphone } from "@phosphor-icons/react";
import type { Challenge } from "../course/schema";
import type { Grade, GradeRequest, InterviewTurn, SavedAnswer } from "../../shared/api-types";
import { Md } from "../ui/Md";
import { Snippet } from "../code/Snippet";
import { play } from "../audio/sfx";
import { PromptAudio } from "../engine/AudioPrompt";
import { ApiError, askInterviewer, gradeAnswer, improveAnswer, listAnswers, saveAnswer } from "./api";
import { newKey } from "../api";
import { useSession } from "../auth/session";
import { CostButton } from "../billing/CostButton";
import { isDemo } from "../platform";
import { useDictation } from "./useDictation";
import { locale, t } from "../i18n";
import { GradeView, ScorePill, Stronger } from "./GradeView";
import { fmtDate, insertAt, mmss, SELF_RATINGS, SOURCE_LABEL, sourceOf } from "./text";
import { scoreOf } from "../../shared/group";
import { courseById, courseOf } from "../course/registry";
import { describeScene, draftOf, live, loadNotes, NOTES, saveDraft, saveNotes, type Elements, type Notes } from "./boardScene";
import "./answers.css";

const Board = lazy(() => import("./Board"));

type Written = Extract<Challenge, { type: "written" }>;
type Phase = "edit" | "grading" | "graded" | "improving" | "rating" | "rated";

const MAX = 8000, BOARD_MAX = 24_000; // match server MAX_ANSWER and MAX_BOARD_ANSWER (board notes plus clarifications)
const TURN_MAX = 730; // one more clarification at the server's limits (300 + 400 characters), with its labels and the heading
/** The interviewer's answers as they go with the notes to the grader and into the saved answer. */
const clarifications = (qa: InterviewTurn[]) => (qa.length ? `\n\nClarifications:\n${qa.map((t) => `Q: ${t.q}\nA: ${t.a}`).join("\n")}` : "");
const SCENE_MAX = 1024 * 1024; // matches server MAX_SCENE

export function WrittenAnswer({ challenge, levelId, onDone, saveOnExit = false, mockId, onMockFailed }: {
  challenge: Written; levelId: string; onDone: (score: number) => void;
  /** Save whatever is written, ungraded, if the component unmounts before the answer was saved (mock clock). */
  saveOnExit?: boolean;
  /** Paid mock session: grading inside it is free. */
  mockId?: string;
  /** The mock's first grade failed and the server refunded the exam. */
  onMockFailed?: () => void;
}) {
  const { me } = useSession();
  const ai = me?.features.ai !== false;
  const board = !!challenge.board;
  const gradeAction = board ? "board_grade" : "grade";
  const [draft] = useState(() => (board ? draftOf("board", challenge.id, mockId) : undefined));
  const [notesDraft] = useState(() => draftOf("notes", challenge.id, mockId));
  // A reload brings back the answer in progress: notes, the paid clarifications and how it was written.
  const [start] = useState<Notes>(() => loadNotes(notesDraft) ?? { text: board ? NOTES : "", qa: [], typed: false, dictated: false });
  const [qa, setQa] = useState<InterviewTurn[]>(start.qa);
  const qaRef = useRef<InterviewTurn[]>(start.qa);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const clar = clarifications(qa);
  const max = board ? BOARD_MAX - clar.length - (asking ? TURN_MAX : 0) : MAX; // room for the answer on its way
  /** " · <n> credits refunded" when billing is on and the action was paid. */
  const refunded = (cost: "grade" | "board_grade" | "improve" | "ask") => {
    const n = me?.credits?.costs[cost];
    return n ? t.answers.refunded(n) : "";
  };
  const [text, setText] = useState(start.text);
  const [phase, setPhase] = useState<Phase>("edit");
  const [grade, setGrade] = useState<Grade | null>(null);
  const [selfScore, setSelfScore] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [left, setLeft] = useState(challenge.seconds ?? 0);
  const [previous, setPrevious] = useState<SavedAnswer[]>([]);
  const [improveFailed, setImproveFailed] = useState(false);
  const [answerId, setAnswerId] = useState<string | null>(null);
  const [drawn, setDrawn] = useState(false);
  const scene = useRef<Elements>([]);
  const used = useRef({ typed: start.typed, dictated: start.dictated });
  const startedAt = useRef(Date.now());
  const area = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(start.text);
  const notesTimer = useRef(0);
  const caret = useRef(0);
  const pendingCaret = useRef<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const phaseRef = useRef<Phase>("edit");
  phaseRef.current = phase;
  const saved = useRef(false);

  const editing = phase === "edit";
  const course = courseById(courseOf(challenge.id));
  const lang = course?.lang;

  const dict = useDictation((chunk) => {
    if (phaseRef.current !== "edit") return; // a final result can land after stop(), once grading started
    const r = insertAt(textRef.current, caret.current, chunk);
    textRef.current = r.text.slice(0, Math.max(max, textRef.current.length)); // a cap that shrank never cuts notes already written
    caret.current = Math.min(r.pos, max);
    pendingCaret.current = caret.current;
    used.current.dictated = true;
    setText(textRef.current);
  }, course?.speech ?? lang);

  useEffect(() => {
    let live = true;
    listAnswers(challenge.id).then((xs) => live && setPrevious(xs), () => {});
    return () => { live = false; };
  }, [challenge.id]);

  /** Something to grade or save: notes beyond the board template, or a drawing. */
  const answered = () => {
    const t = textRef.current.trim();
    return (!!t && t !== NOTES.trim()) || live(scene.current).length > 0;
  };

  const record = (extra: Pick<SavedAnswer, "grade" | "selfScore">) => {
    saved.current = true;
    const elements = live(scene.current);
    // A board past the server's limit stays out; the notes and the grade still save.
    const withBoard = board && new TextEncoder().encode(JSON.stringify({ elements })).length <= SCENE_MAX;
    return saveAnswer({
      challengeId: challenge.id, levelId, prompt: challenge.prompt, answer: textRef.current.trim() + clarifications(qaRef.current),
      source: sourceOf(used.current.typed, used.current.dictated),
      seconds: Math.round((Date.now() - startedAt.current) / 1000),
      ...extra,
      ...(withBoard && { board: { elements } }),
    }).then((a) => {
      // On the server now: the next attempt starts blank.
      if (draft) saveDraft(draft, null);
      saveNotes(notesDraft, null);
      return a;
    });
  };

  useEffect(() => () => {
    abort.current?.abort();
    if (saveOnExit && !saved.current && answered()) record({}).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Writes the notes in progress, if a write is pending. */
  const flushNotes = () => {
    if (!notesTimer.current) return;
    clearTimeout(notesTimer.current);
    notesTimer.current = 0;
    saveNotes(notesDraft, { text: textRef.current, qa: qaRef.current, ...used.current });
  };
  // Like the board: written a moment after each change, and at once when editing stops, before the answer is saved.
  // That save drops the draft, and a late write would bring it back.
  useEffect(() => {
    if (!editing) { flushNotes(); return; }
    clearTimeout(notesTimer.current);
    notesTimer.current = window.setTimeout(flushNotes, 600);
  }, [text, qa, editing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => flushNotes, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!challenge.seconds || !editing) return;
    // Soft limit: past zero it counts overtime instead of cutting the answer off.
    const t = setInterval(() => setLeft((s) => s - 1), 1000);
    return () => clearInterval(t);
  }, [challenge.seconds, editing]);

  useEffect(() => {
    if (challenge.seconds && editing && left > 0 && left <= 10) play("tick");
  }, [left]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (!editing) dict.stop(); }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
    if (pendingCaret.current !== null && document.activeElement === el) el.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [text]);

  async function save(extra: Pick<SavedAnswer, "grade" | "selfScore">) {
    const a = await record(extra).catch(() => { setNotice(t.common.couldntSave); return null; });
    setAnswerId(a?.id ?? null);
  }

  /** The board for the grader, when something is drawn. */
  async function shot(): Promise<Pick<GradeRequest, "board">> {
    const { snapshot } = await import("./Board"); // already loaded: the board is on screen
    const img = await snapshot(scene.current);
    return img ? { board: { ...img, ...describeScene(scene.current) } } : {};
  }

  async function correct() {
    if (!editing || !answered() || !ai || isDemo) return;
    setPhase("grading");
    setNotice("");
    abort.current = new AbortController();
    try {
      const extra = board ? await shot() : {};
      const g = await gradeAnswer({ challengeId: challenge.id, answer: text.trim() + clar, ...(mockId && { mockId }), ...extra }, newKey(), abort.current.signal);
      setGrade(g);
      setPhase("graded");
      await save({ grade: g });
      onDone(g.score);
    } catch (e) {
      if (abort.current?.signal.aborted) return; // unmounted
      if (e instanceof ApiError && (e.status === 400 || e.status === 402)) {
        if (e.status === 400) setNotice(e.message); // 402 opened the top-up sheet; the answer stays for a retry
        setPhase("edit");
      } else if (mockId && e instanceof ApiError && e.body.refunded === true) {
        onMockFailed?.();
      } else {
        const timeout = e instanceof DOMException && e.name === "TimeoutError";
        const paid = !mockId && (timeout || (e instanceof ApiError && e.body.refunded === true));
        setNotice(`${timeout ? t.answers.graderTimedOut : t.answers.graderUnavailable}${paid ? refunded(gradeAction) : ""}`);
        setPhase("rating");
      }
    }
  }

  async function improve() {
    if (!grade || !answerId || phase !== "graded") return;
    setPhase("improving");
    setNotice("");
    try {
      const imp = await improveAnswer(answerId, newKey());
      setGrade({ ...grade, ...imp });
      setImproveFailed(false);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 402)) {
        setImproveFailed(true);
        setNotice(`${t.answers.couldntWriteIt}${e instanceof ApiError && e.body.refunded === true ? refunded("improve") : ""}`);
      }
    }
    setPhase("graded");
  }

  async function ask() {
    const q = question.trim();
    if (!q || asking) return;
    setAsking(true);
    setNotice("");
    try {
      const { answer } = await askInterviewer({ challengeId: challenge.id, question: q, history: qaRef.current }, newKey());
      qaRef.current = [...qaRef.current, { q, a: answer }];
      setQa(qaRef.current);
      setQuestion("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) setNotice(e.message);
      else if (!(e instanceof ApiError && e.status === 402)) { // 402 opened the top-up sheet
        const timeout = e instanceof DOMException && e.name === "TimeoutError";
        setNotice(`${timeout ? t.answers.interviewerTimedOut : t.answers.interviewerUnavailable}${timeout || (e instanceof ApiError && e.body.refunded === true) ? refunded("ask") : ""}`);
      }
    }
    setAsking(false);
  }

  async function rate(score: number) {
    setSelfScore(score);
    setPhase("rated");
    if (answered()) await save({ selfScore: score });
    onDone(score);
  }

  const toggleMic = () => (dict.recording ? dict.stop() : (area.current?.focus(), dict.start()));
  const syncCaret = () => { caret.current = area.current?.selectionStart ?? textRef.current.length; };
  const graded = phase === "graded" || phase === "improving";
  const showModel = graded || phase === "rating" || phase === "rated";
  const hasAnswer = (!!text.trim() && text.trim() !== NOTES.trim()) || drawn;
  // Questions stop when one more answer would push notes and clarifications past BOARD_MAX, or past the server's 12 earlier turns.
  const canAsk = board && editing && ai && !isDemo && qa.length <= 12 && text.length + clar.length + TURN_MAX <= BOARD_MAX;

  const prompt = (
    <div className="wa-prompt">
      <Md text={challenge.prompt} />
      {challenge.audio && <PromptAudio src={challenge.audio} slow={challenge.audioSlow} />}
      {challenge.seconds ? (
        <span className={`wa-timer${left <= 10 ? " wa-timer-low" : ""}`} role="timer" aria-label={left < 0 ? t.answers.overtime : t.answers.timeLeft}>{left < 0 ? `+${mmss(-left)}` : mmss(left)}</span>
      ) : null}
    </div>
  );
  const rest = (
    <>
      {challenge.code && <Snippet lang={challenge.code.lang} src={challenge.code.src} />}

      <div className={`wa-field${dict.recording ? " is-rec" : ""}`}>
        <textarea
          ref={area}
          value={text}
          rows={4}
          maxLength={max}
          readOnly={!editing}
          aria-label={t.answers.yourAnswer}
          onChange={(e) => {
            textRef.current = e.target.value;
            used.current.typed = true;
            setText(e.target.value);
            syncCaret();
          }}
          onSelect={syncCaret}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); correct(); }
          }}
        />
        {dict.supported && editing && (
          <button
            type="button"
            className={`wa-mic${dict.recording ? " on" : ""}`}
            aria-label={dict.recording ? t.answers.stopDictation : t.answers.dictate}
            aria-pressed={dict.recording}
            onClick={toggleMic}
          >
            <Microphone size={20} weight={dict.recording ? "fill" : "regular"} aria-hidden />
          </button>
        )}
      </div>
      {dict.interim && <p className="wa-interim" aria-live="polite">{dict.interim}</p>}
      {dict.recording && !dict.interim && <p className="wa-interim" aria-live="polite">{t.answers.listening}</p>}
      {dict.error && <p className="wa-error" role="alert">{dict.error}</p>}
      {board && (qa.length > 0 || canAsk) && (
        <div className="wa-ask" aria-live="polite">
          {qa.length > 0 && (
            <dl className="wa-qa">
              {qa.map((x, i) => <Fragment key={i}><dt>{x.q}</dt><dd>{x.a}</dd></Fragment>)}
            </dl>
          )}
          {canAsk && (
            <form className="wa-ask-row" onSubmit={(e) => { e.preventDefault(); ask(); }}>
              <input className="scr-input" value={question} maxLength={300} aria-label={t.answers.question} readOnly={asking} onChange={(e) => setQuestion(e.target.value)} />
              <CostButton action="ask" label={t.answers.ask} busy={asking} busyLabel={t.answers.asking} disabled={!question.trim()} className="btn ghost" onPress={ask} />
            </form>
          )}
        </div>
      )}
      {notice && <p className="wa-notice" role="status">{notice}</p>}

      {(phase === "edit" || phase === "grading") && (
        <div className="wa-actions">
          {ai && (mockId ? (
            <button type="button" className="btn" onClick={correct} disabled={!hasAnswer || phase === "grading"} aria-keyshortcuts="Control+Enter Meta+Enter">
              {phase === "grading" ? t.answers.grading : t.answers.grade}
            </button>
          ) : (
            <CostButton action={gradeAction} label={t.answers.grade} busy={phase === "grading"} busyLabel={t.answers.grading} disabled={!hasAnswer} keyshortcuts="Control+Enter Meta+Enter" onPress={correct} />
          ))}
          <button type="button" className="btn ghost" onClick={() => setPhase("rating")} disabled={phase === "grading"}>
            {t.answers.showModelAnswer}
          </button>
        </div>
      )}

      {grade && graded && <GradeView grade={grade} />}

      {showModel && (
        <section className="wa-model">
          <h4>{t.answers.modelAnswer}</h4>
          <Md text={challenge.model} />
          {challenge.explain && <Md text={challenge.explain} className="wa-explain" />}
        </section>
      )}

      {grade && graded && !grade.improved && answerId && !board && (
        <div className="wa-actions">
          <CostButton action="improve" label={improveFailed ? t.common.retry : t.answers.strongerAnswer} busy={phase === "improving"} busyLabel={t.answers.writing} className="btn ghost" onPress={improve} />
        </div>
      )}

      {phase === "rating" && (
        <div className="wa-actions" role="group" aria-label={t.answers.selfRating}>
          {SELF_RATINGS.map((r) => (
            <button key={r.label} type="button" className="btn ghost" disabled={!hasAnswer && r.score > 2} onClick={() => rate(r.score)}>{r.label}</button>
          ))}
        </div>
      )}
      {phase === "rated" && selfScore !== null && <p className="wa-self"><ScorePill score={selfScore} /></p>}

      {previous.length > 0 && (
        <details className="wa-prev">
          <summary>{t.answers.previousAttempts(previous.length)}</summary>
          <ul>
            {previous.map((a) => (
              <li key={a.id}>
                <div className="wa-prev-meta">
                  <span>{fmtDate(a.createdAt, locale)}</span>
                  <span>{SOURCE_LABEL[a.source]}</span>
                  <ScorePill score={scoreOf(a)} />
                </div>
                <p>{a.answer}</p>
                {a.grade && <Stronger grade={a.grade} />}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );

  if (!board) return <div className="wa card">{prompt}{rest}</div>;
  return (
    <div className="wa-board card">
      {prompt}
      <div className="wab">
        <Suspense fallback={null}>
          <Board draft={draft} readOnly={!editing} onChange={(els) => { scene.current = els; setDrawn(els.some((e) => !e.isDeleted)); }} />
        </Suspense>
      </div>
      <div className="wa">{rest}</div>
    </div>
  );
}
