import { useState } from "react";
import type { Challenge } from "../course/schema";
import { Md } from "../ui/Md";
import { react } from "../questie/Questie";
import { Snippet } from "../code/Snippet";
import { play } from "../audio/sfx";
import { ChallengeBody, Feedback, kicker } from "./Challenge";
import { PromptAudio } from "./AudioPrompt";
import type { Result } from "./store";
import { t } from "../i18n";

/** A challenge inline in theory: same inputs and feedback, never recorded. */
export function Practice({ c }: { c: Challenge }) {
  const [attempt, setAttempt] = useState(0);
  return <PracticeRun key={attempt} c={c} onAgain={() => { play("click"); setAttempt((a) => a + 1); }} />;
}

function PracticeRun({ c, onAgain }: { c: Challenge; onAgain: () => void }) {
  const [result, setResult] = useState<Result | null>(null);
  const finish = (r: Result) => {
    if (result) return;
    play(r === "ok" ? "ok" : r === "partial" ? "submit" : "bad");
    react(r === "ok" ? "happy" : r === "partial" ? "think" : "sad");
    setResult(r);
  };
  return (
    <div className="practice">
      <div className="qtype">{kicker(c)}</div>
      <Md text={c.prompt} />
      {c.audio && <PromptAudio src={c.audio} slow={c.audioSlow} />}
      {c.code && <Snippet lang={c.code.lang} src={c.code.src} />}
      <ChallengeBody c={c} done={result !== null} onResult={finish} />
      {result && <Feedback c={c} result={result} />}
      {result && result !== "ok" && (
        <div className="row end">
          <button type="button" className="btn ghost" onClick={onAgain}>{t.engine.again}</button>
        </div>
      )}
    </div>
  );
}
