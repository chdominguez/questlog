import { useEffect } from "react";
import type { TheoryBlock, TheoryCard } from "../course/schema";
import { Md } from "../ui/Md";
import { Snippet } from "../code/Snippet";
import { Mermaid } from "../diagram/Mermaid";
import { Flow } from "../diagram/Flow";
import { Trace } from "../code/Trace";
import { getArt } from "../art";
import { play } from "../audio/sfx";
import { Drill } from "./Drill";
import { Practice } from "./Practice";
import { say } from "../questie/Questie";
import { courseOf } from "../course/registry";
import { ReportButton } from "../library/ReportButton";
import { Sources } from "./Sources";
import { Jump } from "./Jump";
import { dispatch, getProgress, useProgress } from "./store";
import { useTheoryCard } from "../narration/card";
import "./engine.css";
import { t } from "../i18n";

export function Block({ b }: { b: TheoryBlock }) {
  switch (b.kind) {
    case "md": return <Md text={b.text} />;
    case "code": return <Snippet lang={b.lang} src={b.src} title={b.title} highlight={b.highlight} />;
    case "mermaid": return <Mermaid src={b.src} caption={b.caption} />;
    case "trace": return <Trace lang={b.lang} src={b.src} title={b.title} steps={b.steps} />;
    case "flow": return <Flow actors={b.actors} steps={b.steps} caption={b.caption} />;
    case "drill": return <Drill b={b} />;
    case "practice": return <Practice c={b.challenge} />;
    case "media": return (
      <figure className="media">
        {b.type === "image" && <img src={b.src} alt={b.alt} loading="lazy" decoding="async" />}
        {b.type === "video" && <video src={b.src} poster={b.poster} aria-label={b.alt} controls playsInline preload="metadata" />}
        {b.type === "audio" && <audio src={b.src} aria-label={b.alt} controls />}
        {b.caption && <figcaption>{b.caption}</figcaption>}
      </figure>
    );
    case "figure": {
      const svg = getArt(b.art);
      return (
        <figure className="figure">
          {svg && <div className="figure-art" aria-hidden={!b.caption} dangerouslySetInnerHTML={{ __html: svg }} />}
          {b.caption && <figcaption>{b.caption}</figcaption>}
        </figure>
      );
    }
  }
}

export const typingTarget = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || !!t.closest?.(".monaco-editor"));
};

/** Card-by-card theory with progress dots; arrows navigate. `level` (qualified key) enables per-card reports. */
/** onEnd: the last card was shown. */
export function Theory({ cards, onDone, onEnd, level }: { cards: TheoryCard[]; onDone: () => void; onEnd?: () => void; level?: string }) {
  const [i, setI] = useTheoryCard(level);
  useEffect(() => { scrollTo(0, 0); }, [i]);
  const last = i >= cards.length - 1;
  useEffect(() => { if (last) onEnd?.(); }, [last]);
  const goTo = (n: number) => { if (n >= 0 && n < cards.length && n !== i) { play("click"); setI(n); } };
  const next = () => (last ? onDone() : goTo(i + 1));

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (typingTarget(e) || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowRight") { e.preventDefault(); next(); }
      if (e.key === "ArrowLeft") { e.preventDefault(); goTo(i - 1); }
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  });

  const p = useProgress();
  const done = (k: number) => p.read.includes(level ?? "") || p.seen.includes(`${level}#${k}`);
  const card = cards[i];
  useEffect(() => { say(card?.tip, true); }, [card]);
  // dispatch only when new: every dispatch stamps updatedAt and schedules a sync
  useEffect(() => { if (level && !getProgress().seen.includes(`${level}#${i}`)) dispatch({ type: "seen", card: `${level}#${i}` }); }, [level, i]);
  if (!card) return null;
  return (
    <section className="theory" aria-label={t.engine.theory}>
      <article key={i} className="card theory-card screen-in">
        <div className="card-head">
          <h2>{card.title}</h2>
          {level && <ReportButton courseId={courseOf(level)} itemId={`${level}#${i}`} />}
        </div>
        {card.blocks.map((b, k) => <Block key={k} b={b} />)}
        <Sources sources={card.sources} />
      </article>
      <div className="theory-nav">
        <button type="button" className="btn ghost" onClick={() => goTo(i - 1)} disabled={i === 0}>{t.engine.previous}</button>
        <div className="dots" role="tablist" aria-label={t.engine.cards}>
          {cards.map((c, k) => (
            <button key={k} type="button" role="tab" aria-selected={k === i} aria-label={c.title}
              className={k === i ? "on" : k < i || done(k) ? "seen" : ""} onClick={() => goTo(k)} />
          ))}
        </div>
        <Jump label={t.engine.cards} className="count-label" up items={cards.map((c, k) => ({ label: c.title, mark: done(k) ? "ok" : null }))} current={i} onPick={goTo}>
          {i + 1}/{cards.length}
        </Jump>
        <button type="button" className="btn" onClick={next} autoFocus>{last ? t.engine.startChallenges : t.engine.next}</button>
      </div>
    </section>
  );
}
