/** Prompt audio, with the slowed-down version under it when the course provides one. */
import "./AudioPrompt.css";

export function PromptAudio({ src, slow }: { src?: string; slow?: string }) {
  if (!src) return null;
  if (!slow) return <audio src={src} controls />;
  return (
    <div className="qaudio">
      <div className="qaudio-row"><span className="tag">1×</span><audio src={src} controls /></div>
      <div className="qaudio-row"><span className="tag">0.75×</span><audio src={slow} controls /></div>
    </div>
  );
}
