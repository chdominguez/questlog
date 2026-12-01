import { afterEach, expect, test, vi } from "vitest";
import { describeScene, draftOf, fitImage, loadDraft, loadNotes, NOTES, saveDraft, saveNotes, type Elements } from "./boardScene";

const el = (o: Record<string, unknown>) => ({ isDeleted: false, version: 1, ...o }) as unknown as Elements[number];

test("describeScene reads labels through their containers and arrows through their bindings", () => {
  const scene = [
    el({ id: "api", type: "rectangle" }),
    el({ id: "t1", type: "text", containerId: "api", originalText: "API\n  server", text: "API\nserver" }),
    el({ id: "db", type: "rectangle" }),
    el({ id: "t2", type: "text", containerId: "db", originalText: "Postgres" }),
    el({ id: "a1", type: "arrow", startBinding: { elementId: "api" }, endBinding: { elementId: "db" }, startArrowhead: null, endArrowhead: "arrow" }),
    el({ id: "t3", type: "text", containerId: "a1", originalText: "writes" }),
    el({ id: "cache", type: "ellipse" }),
    el({ id: "a2", type: "arrow", startBinding: { elementId: "api" }, endBinding: { elementId: "cache" }, startArrowhead: "arrow", endArrowhead: "arrow" }),
    el({ id: "note", type: "text", containerId: null, originalText: "Out of scope: search" }),
    el({ id: "a3", type: "arrow", startBinding: { elementId: "note" }, endBinding: { elementId: "db" }, startArrowhead: "arrow", endArrowhead: null }),
    el({ id: "a4", type: "arrow", startBinding: { elementId: "api" }, endBinding: null, endArrowhead: "arrow" }), // loose end
    el({ id: "gone", type: "text", containerId: null, originalText: "Kafka", isDeleted: true }), // erased
    el({ id: "a5", type: "arrow", startBinding: { elementId: "db" }, endBinding: { elementId: "api" }, isDeleted: true }),
  ];
  expect(describeScene(scene)).toEqual({
    labels: ["API server", "Postgres", "writes", "Out of scope: search"],
    edges: ["API server → Postgres (writes)", "API server ↔ ellipse", "Out of scope: search ← Postgres"],
  });
});

test("describeScene reads a board drawn in Excalidraw 0.18 (saved scene, fields trimmed)", () => {
  const scene = [
    { id: "e1", type: "rectangle", boundElements: [{ type: "text", id: "e2" }, { type: "arrow", id: "e3" }] },
    { id: "e2", type: "text", containerId: "e1", originalText: "Client" },
    { id: "e4", type: "rectangle", boundElements: [{ type: "text", id: "e5" }, { type: "arrow", id: "e3" }, { type: "arrow", id: "e6" }] },
    { id: "e5", type: "text", containerId: "e4", originalText: "API" },
    { id: "e7", type: "rectangle", boundElements: [{ type: "text", id: "e8" }, { type: "arrow", id: "e6" }] },
    { id: "e8", type: "text", containerId: "e7", originalText: "Postgres" },
    { id: "e3", type: "arrow", startArrowhead: null, endArrowhead: "arrow", startBinding: { elementId: "e1" }, endBinding: { elementId: "e4" }, boundElements: [{ type: "text", id: "e9" }] },
    { id: "e9", type: "text", containerId: "e3", originalText: "HTTPS" },
    { id: "e6", type: "arrow", startArrowhead: null, endArrowhead: "arrow", startBinding: { elementId: "e4" }, endBinding: { elementId: "e7" }, boundElements: [{ type: "text", id: "e10" }] },
    { id: "e10", type: "text", containerId: "e6", originalText: "SQL" },
    { id: "e11", type: "text", containerId: null, originalText: "Out of scope: search, sharing" },
  ].map(el);
  expect(describeScene(scene)).toEqual({
    labels: ["Client", "API", "Postgres", "HTTPS", "SQL", "Out of scope: search, sharing"],
    edges: ["Client → API (HTTPS)", "API → Postgres (SQL)"],
  });
});

test("describeScene stays within the server's 300 items of 300 characters", () => {
  const scene = Array.from({ length: 400 }, (_, i) => el({ id: `t${i}`, type: "text", containerId: null, originalText: `${i} ${"x".repeat(400)}` }));
  const { labels } = describeScene(scene);
  expect(labels).toHaveLength(300);
  expect(labels.every((l) => l.length === 300)).toBe(true);
});

test("fitImage: PNG when it fits, WebP past 1 MB, then a shorter long edge; null past 1.5 MB", async () => {
  const MB = 1024 * 1024;
  const run = async (size: (mime: string, edge: number) => [string, number]) => {
    const asked: string[] = [];
    const blob = await fitImage(async (mime, edge) => {
      asked.push(`${mime} ${edge}`);
      const [type, n] = size(mime, edge);
      return new Blob([new Uint8Array(n)], { type });
    });
    return { asked, type: blob?.type ?? null };
  };
  expect(await run(() => ["image/png", 0.9 * MB])).toEqual({ asked: ["image/png 1568"], type: "image/png" });
  expect(await run((m) => [m, m === "image/png" ? 3 * MB : 0.5 * MB])).toEqual({ asked: ["image/png 1568", "image/webp 1568"], type: "image/webp" });
  expect(await run((m, e) => [m, e > 1000 ? 1.2 * MB : 0.8 * MB]))
    .toEqual({ asked: ["image/png 1568", "image/webp 1568", "image/webp 1176", "image/webp 882"], type: "image/webp" });
  // WebKit answers a WebP request with a PNG: keep shrinking the PNG.
  expect(await run((_, e) => ["image/png", e > 1000 ? 1.2 * MB : 0.8 * MB]))
    .toEqual({ asked: ["image/png 1568", "image/webp 1568", "image/png 1176", "image/png 882"], type: "image/png" });
  expect((await run((m) => [m, 2 * MB])).type).toBeNull();
});

/** Map-backed localStorage and sessionStorage. */
const stubStorage = () => {
  const stores = { localStorage: new Map<string, string>(), sessionStorage: new Map<string, string>() };
  for (const [name, m] of Object.entries(stores)) {
    vi.stubGlobal(name, { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
  }
  return stores;
};
afterEach(() => { vi.unstubAllGlobals(); });

test("drafts keep only what is on the board, in the storage the draft names", () => {
  const stores = stubStorage();
  const level = draftOf("board", "c:d"), mock = draftOf("board", "c:d", "m1");
  expect([level, mock]).toEqual([{ key: "ql.board.c:d", session: false }, { key: "ql.board.m1.c:d", session: true }]);
  saveDraft(level, [el({ id: "r" }), el({ id: "x", isDeleted: true })]);
  expect(loadDraft(level)?.map((e) => e.id)).toEqual(["r"]);
  expect(loadDraft(mock)).toBeUndefined();
  saveDraft(mock, [el({ id: "m" })]);
  expect([...stores.sessionStorage.keys()]).toEqual(["ql.board.m1.c:d"]);
  saveDraft(level, null);
  expect(stores.localStorage.size).toBe(0);
});

test("notes drafts keep the text, the answers and how it was written, apart for levels and each mock", () => {
  const stores = stubStorage();
  const level = draftOf("notes", "c:d"), mock = draftOf("notes", "c:d", "m1");
  expect([level, mock]).toEqual([{ key: "ql.notes.c:d", session: false }, { key: "ql.notes.m1.c:d", session: true }]);
  const qa = [{ q: "How many users?", a: "2,000 teams." }];
  const notes = { text: `${NOTES}Scale: 50 writes a second`, qa, typed: true, dictated: true };
  saveNotes(level, notes);
  expect(loadNotes(level)).toEqual(notes);
  expect(loadNotes(mock)).toBeUndefined(); // a mock never sees level drafts
  saveNotes(mock, { ...notes, text: "Mock notes", typed: false });
  expect(loadNotes(level)).toEqual(notes); // nor a level a mock's
  expect(loadNotes(mock)).toEqual({ ...notes, text: "Mock notes", typed: false });
  expect(loadNotes(draftOf("notes", "c:d", "m2"))).toBeUndefined(); // nor another mock's
  saveNotes(mock, null);
  expect(stores.sessionStorage.size).toBe(0);
});

test("notes drafts never hold the bare template, and skip what they can't read", () => {
  const stores = stubStorage();
  const d = draftOf("notes", "c:d");
  const qa = [{ q: "How many users?", a: "2,000 teams." }];
  for (const text of [` ${NOTES} `, "", " \n"]) {
    saveNotes(d, { text: "Some notes", qa: [], typed: true, dictated: false });
    saveNotes(d, { text, qa: [], typed: true, dictated: false }); // blank again: the stored draft goes
    expect(stores.localStorage.has(d.key)).toBe(false);
  }
  saveNotes(d, { text: NOTES, qa, typed: false, dictated: false }); // paid answers keep it
  expect(loadNotes(d)).toEqual({ text: NOTES, qa, typed: false, dictated: false });
  for (const bad of [
    "{nope", "null", "1", JSON.stringify({ text: NOTES, qa: [], typed: true }), JSON.stringify({ text: 1, qa: [] }),
    JSON.stringify({ text: "x" }), JSON.stringify({ text: "x", qa: [null] }), JSON.stringify({ text: "x", qa: [{ q: "q" }] }),
  ]) {
    stores.localStorage.set(d.key, bad);
    expect(loadNotes(d), bad).toBeUndefined();
  }
  stores.localStorage.set(d.key, JSON.stringify({ text: "x", qa: [] })); // flags default to not used
  expect(loadNotes(d)).toEqual({ text: "x", qa: [], typed: false, dictated: false });
});
