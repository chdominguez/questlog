import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { ArrowLeft, Keyboard, Lightning, ListNumbers, SquaresFour, Trophy } from "@phosphor-icons/react";
import { q, type Course } from "../course/registry";
import type { Level } from "../course/schema";
import { isUnlocked } from "../engine/levels";
import { play } from "../audio/sfx";
import { burst } from "../engine/Celebrate";
import { Hud } from "../engine/Hud";
import { dispatch, getProgress } from "../engine/store";
import { NotFound } from "../screens/NotFound";
import { t } from "../i18n";
import { href } from "../ui/route";
import { buildPool, MIN, type Pool } from "./pool";
import { secs } from "./shell";
import { SpeedQuiz } from "./SpeedQuiz";
import { MatchRace } from "./MatchRace";
import { OrderRush } from "./OrderRush";
import { Falling } from "./Falling";
import "../screens/screens.css";
import "./games.css";

export interface PlayProps { pool: Pool; onEnd: (value: number) => void }
interface GameDef { id: string; name: string; Icon: typeof Lightning; size: (p: Pool) => number; min: number; lower?: boolean; Play: ComponentType<PlayProps> }

export const GAMES: GameDef[] = [
  { id: "quiz", name: t.games.quiz, Icon: Lightning, size: (p) => p.quiz.length, min: MIN.quiz, Play: SpeedQuiz },
  { id: "match", name: t.games.match, Icon: SquaresFour, size: (p) => p.pairs.length, min: MIN.match, lower: true, Play: MatchRace },
  { id: "order", name: t.games.order, Icon: ListNumbers, size: (p) => p.orders.length, min: MIN.order, lower: true, Play: OrderRush },
  { id: "falling", name: t.games.falling, Icon: Keyboard, size: (p) => p.typing.length, min: MIN.falling, Play: Falling },
];

export const fmt = (g: GameDef, v: number) => (g.lower ? secs(v) : String(v));

/** Best and plays key: per course, or per level for a level's own arcade. */
export const gameKey = (owner: string, game: string) => `${owner}:${game}`;
/** A level's own arcade pool: only its challenges. */
export const levelPool = (level: Level) => buildPool([level], { levels: {}, unlockAll: true });

/** level: local level id when played from that level's start screen. */
export function GameScreen({ course, game, level }: { course: Course; game: string; level?: string }) {
  const g = GAMES.find((x) => x.id === game);
  const at = level ? course.levels.findIndex((l) => l.id === q(course.id, level)) : -1;
  const lv = at >= 0 && isUnlocked(course.levels, at, getProgress()) ? course.levels[at] : undefined;
  const [round, setRound] = useState(0);
  const [phase, setPhase] = useState<"count" | "play" | "end">("count");
  const [value, setValue] = useState(0);
  const pool = useMemo(() => (lv ? levelPool(lv) : buildPool(course.levels, getProgress())), [course, lv, round]);
  if (!g || (level && !lv)) return <NotFound />;
  const ready = g.size(pool) >= g.min;
  const exit = lv ? { to: href.level(course.id, lv.id), label: t.common.back } : { to: href.arcade(course.id), label: t.games.arcade };

  return (
    <>
      <Hud />
      <section className="game">
        <div className="game-head">
          <a className="back" href={exit.to} aria-label={exit.label}><ArrowLeft aria-hidden /></a>
          <h1>{g.name}</h1>
        </div>
        {!ready && <a className="btn" href={exit.to}>{exit.label}</a>}
        {ready && phase === "count" && <Countdown onDone={() => setPhase("play")} />}
        {ready && phase === "play" && <g.Play key={round} pool={pool} onEnd={(v) => { setValue(v); setPhase("end"); }} />}
        {ready && phase === "end" && (
          <End key={round} g={g} owner={lv?.id ?? course.id} exit={exit} value={value} onAgain={() => { setRound(round + 1); setPhase("count"); }} />
        )}
      </section>
    </>
  );
}

function Countdown({ onDone }: { onDone: () => void }) {
  const [n, setN] = useState(3);
  useEffect(() => {
    play(n ? "countdown" : "go");
    const t = setTimeout(() => (n ? setN(n - 1) : onDone()), n ? 700 : 450);
    return () => clearTimeout(t);
  }, [n]);
  return <div key={n} className="game-count" role="timer" aria-live="assertive">{n || t.games.go}</div>;
}

function End({ g, owner, exit, value, onAgain }: { g: GameDef; owner: string; exit: { to: string; label: string }; value: number; onAgain: () => void }) {
  const key = gameKey(owner, g.id);
  const [prev] = useState(() => getProgress().best[key]);
  const isNew = prev === undefined ? g.lower || value > 0 : g.lower ? value < prev : value > prev;
  const again = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dispatch({ type: "best", key, value, lower: g.lower });
    play(isNew ? "levelup" : "ok");
    if (isNew) burst(true);
    again.current?.focus();
  }, []);
  return (
    <div className="game-end">
      <div className="game-end-value">{fmt(g, value)}</div>
      {isNew
        ? <div className="game-new"><Trophy weight="duotone" aria-hidden="true" />{t.games.newBest}</div>
        : prev !== undefined && <div className="game-best">{t.games.best(fmt(g, prev))}</div>}
      <div className="game-actions">
        <button ref={again} type="button" className="btn" onClick={onAgain}>{t.games.playAgain}</button>
        <a className="btn ghost" href={exit.to}>{exit.label}</a>
      </div>
    </div>
  );
}
