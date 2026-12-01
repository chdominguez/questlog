// Board helpers with no Excalidraw at runtime (type imports only), so node tests and the server build never load it.
// Not board.ts: on case-insensitive disks (macOS, the iOS build) "./Board" would resolve to it instead of Board.tsx.
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { InterviewTurn } from "../../shared/api-types";

export type Elements = readonly ExcalidrawElement[];
/** Where a board or notes in progress are kept: a mock's in sessionStorage, which lasts exactly as long as the mock session. */
export type Draft = { key: string; session: boolean };
/** Notes in progress: the text, the interviewer's answers so far, and how the text was written. */
export type Notes = { text: string; qa: InterviewTurn[]; typed: boolean; dictated: boolean };

/** The board challenge's notes template: on its own it is neither an answer nor a draft. */
export const NOTES = "Functional:\nNon-functional:\nScale:\nOut of scope:\nAPI:\n";

export const live = (els: Elements) => els.filter((e) => !e.isDeleted);
const line = (s: string) => s.replace(/\s+/g, " ").trim();
const cap = (xs: string[]) => xs.slice(0, 300).map((x) => x.slice(0, 300)); // the server's /grade limits

/** Text the grader reads next to the image: every label, and each arrow as "From → To (label)". */
export function describeScene(elements: Elements): { labels: string[]; edges: string[] } {
  const els = live(elements);
  const labelOf = new Map<string, string>(); // container (shape or arrow) id -> its text
  for (const e of els) if (e.type === "text" && e.containerId) labelOf.set(e.containerId, line(e.originalText));
  const name = (id: string) => {
    const e = els.find((x) => x.id === id);
    return e?.type === "text" ? line(e.originalText) : labelOf.get(id) ?? e?.type ?? "?";
  };
  const labels = [...new Set(els.flatMap((e) => (e.type === "text" && line(e.originalText) ? [line(e.originalText)] : [])))];
  const edges = els.flatMap((e) => {
    if (e.type !== "arrow" || !e.startBinding || !e.endBinding) return [];
    const dir = e.startArrowhead && e.endArrowhead ? "↔" : e.startArrowhead ? "←" : e.endArrowhead ? "→" : "—";
    const label = labelOf.get(e.id);
    return [`${name(e.startBinding.elementId)} ${dir} ${name(e.endBinding.elementId)}${label ? ` (${label})` : ""}`];
  });
  return { labels: cap(labels), edges: cap(edges) };
}

export const MAX_EDGE = 1568;
const SOFT = 1024 * 1024, HARD = 1.5 * 1024 * 1024; // the server takes up to HARD decoded

/**
 * Renders until the image is small enough to send: PNG first, WebP past 1 MB, then a shorter long edge.
 * Keeps whatever type the browser produced (WebKit hands back PNG for WebP). Null when nothing fits under 1.5 MB.
 */
export async function fitImage(render: (mime: string, maxEdge: number) => Promise<Blob>): Promise<Blob | null> {
  let edge = MAX_EDGE;
  let blob = await render("image/png", edge);
  if (blob.size > SOFT) blob = await render("image/webp", edge);
  while (blob.size > SOFT && edge > 400) blob = await render(blob.type, (edge = Math.round(edge * 0.75)));
  return blob.size <= HARD ? blob : null;
}

/** A challenge's board or notes in progress. A mock's never meet level practice or another mock: their own keys, in sessionStorage. */
export const draftOf = (kind: "board" | "notes", challengeId: string, mockId?: string): Draft =>
  ({ key: `ql.${kind}.${mockId ? `${mockId}.` : ""}${challengeId}`, session: !!mockId });

const area = (d: Draft) => (d.session ? sessionStorage : localStorage);
const read = (d: Draft) => { try { return JSON.parse(area(d).getItem(d.key) ?? "null"); } catch { return null; } };
/** Stores a draft; null drops it. */
function write(d: Draft, value: object | null): void {
  try { if (value) area(d).setItem(d.key, JSON.stringify(value)); else area(d).removeItem(d.key); } catch { /* full or off */ }
}

export function loadDraft(d: Draft): Elements | undefined {
  return (read(d) as { elements?: Elements } | null)?.elements;
}

/** Saves the board in progress; null drops it. */
export function saveDraft(d: Draft, elements: Elements | null): void {
  write(d, elements && { elements: live(elements) });
}

/** Nothing beyond the template, and no answers. */
const blank = (n: Notes) => (!n.text.trim() || n.text.trim() === NOTES.trim()) && !n.qa.length;
const isTurn = (t: Partial<InterviewTurn> | null) => typeof t?.q === "string" && typeof t.a === "string";

/** The notes in progress; undefined when there are none, or they are malformed (a bad qa would break every render) or blank. */
export function loadNotes(d: Draft): Notes | undefined {
  const n = read(d);
  if (typeof n?.text !== "string" || !Array.isArray(n.qa) || !n.qa.every(isTurn)) return undefined;
  const notes: Notes = { text: n.text, qa: n.qa, typed: !!n.typed, dictated: !!n.dictated };
  return blank(notes) ? undefined : notes;
}

/** Saves the notes in progress; blank ones, like null, drop the draft. */
export function saveNotes(d: Draft, n: Notes | null): void {
  write(d, n && !blank(n) ? n : null);
}
