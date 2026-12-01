// Board helpers with no Excalidraw at runtime (type imports only), so node tests and the server build never load it.
// Not board.ts: on case-insensitive disks (macOS, the iOS build) "./Board" would resolve to it instead of Board.tsx.
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

export type Elements = readonly ExcalidrawElement[];
/** Where a board in progress is kept: a mock's in sessionStorage, which lasts exactly as long as the mock session. */
export type Draft = { key: string; session: boolean };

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

const area = (d: Draft) => (d.session ? sessionStorage : localStorage);

export function loadDraft(d: Draft): Elements | undefined {
  try { return (JSON.parse(area(d).getItem(d.key) ?? "null") as { elements?: Elements } | null)?.elements; } catch { return undefined; }
}

/** Saves the board in progress; null drops it. */
export function saveDraft(d: Draft, elements: Elements | null): void {
  try { if (elements) area(d).setItem(d.key, JSON.stringify({ elements: live(elements) })); else area(d).removeItem(d.key); } catch { /* full or off */ }
}
