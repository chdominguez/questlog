import type Anthropic from "@anthropic-ai/sdk";
import { beforeEach, expect, test, vi } from "vitest";
import type { Grade, Improvement, MockStart, SavedAnswer } from "../shared/api-types";
import { CourseSchema } from "../src/course/schema";
import { resolve } from "../src/course/registry";
import { createApi, type Deps, type Env } from "./api";
import { memoryDb } from "./db";
import { testEnv } from "./env";
import { claudeGrader, parseGrade } from "./grader";
import { mockQuestions } from "./grading";

// Fake credits ledger (WP4 owns the real one): one balance, charge = spend, run, refund on throw.
const bank = vi.hoisted(() => ({ balance: 0, spent: [] as { action: string; cost: number; refunded: boolean }[] }));
vi.mock("./credits", async (orig) => {
  const real = await orig<typeof import("./credits")>();
  const { COSTS } = await import("../shared/pricing");
  const { err } = await import("./errors");
  const charge: typeof real.charge = async (c, action, _ref, run) => {
    const cost = COSTS[action];
    if (bank.balance < cost) return err(c, 402, "insufficient_credits", { action, cost, balance: bank.balance });
    bank.balance -= cost;
    const s = { action, cost, refunded: false };
    bank.spent.push(s);
    try { return await run(`s${bank.spent.length - 1}`); } catch {
      s.refunded = true;
      bank.balance += cost;
      return err(c, 502, "ai_failed", { refunded: true });
    }
  };
  const refund: typeof real.refund = (_db, id) => {
    const s = bank.spent[Number(id.slice(1))];
    if (!s || s.refunded) return false;
    s.refunded = true;
    bank.balance += s.cost;
    return true;
  };
  const balance = (() => ({ plan: 0, topup: bank.balance, total: bank.balance, planExpiresAt: null, freeCourses: 0 })) as typeof real.balance;
  return { ...real, metered: () => true, charge, refund, balance };
});

const course = resolve(CourseSchema.parse({
  id: "t", title: "T", lang: "en", mock: { title: "Exam", seconds: 600 },
  levels: [
    { id: "l1", order: 1, title: "L1", theory: [], challenges: [
      { id: "w1", type: "written", prompt: "P1", model: "M1", keyPoints: ["a", "b"] },
      { id: "q", type: "quiz", prompt: "Q", options: ["a", "b"], answer: 0 },
    ] },
    { id: "l2", order: 2, title: "Boss", boss: true, theory: [], challenges: [
      { id: "w2", type: "written", prompt: "P2", model: "M2", keyPoints: ["a", "b"] },
    ] },
  ],
}));
const plain = resolve(CourseSchema.parse({
  id: "p", title: "P", lang: "en",
  levels: [{ id: "l", order: 1, title: "L", theory: [], challenges: [{ id: "w", type: "written", prompt: "P", model: "M", keyPoints: ["a", "b"] }] }],
}));

const quizOnly = resolve(CourseSchema.parse({
  id: "z", title: "Z", lang: "en",
  levels: [{ id: "l", order: 1, title: "L", theory: [], challenges: [{ id: "q", type: "quiz", prompt: "Q", options: ["a", "b"], answer: 0 }] }],
}));
const huge = resolve(CourseSchema.parse({
  id: "h", title: "H", lang: "en",
  levels: [{ id: "l", order: 1, title: "L", theory: [], challenges: [{ id: "w", type: "written", prompt: "P", model: "M".repeat(20_000), keyPoints: ["a", "b"] }] }],
}));

const design = resolve(CourseSchema.parse({
  id: "d", title: "D", lang: "en", mock: { title: "Design interview", seconds: 2700 },
  levels: [
    { id: "l1", order: 1, title: "L1", theory: [], challenges: [{ id: "w", type: "written", prompt: "P", model: "M", keyPoints: ["a", "b"] }] },
    { id: "boss", order: 2, title: "Boss", boss: true, theory: [], challenges: [
      { id: "b1", type: "written", board: true, prompt: "Design A", model: "M", keyPoints: ["a", "b"] },
      { id: "b2", type: "written", board: true, prompt: "Design B", model: "M", keyPoints: ["a", "b"] },
      { id: "w2", type: "written", prompt: "P2", model: "M2", keyPoints: ["a", "b"] },
    ] },
  ],
}));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = Buffer.concat([PNG, Buffer.alloc(24)]).toString("base64");
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 "), Buffer.alloc(16)]).toString("base64");
const shot = { image: png, mime: "image/png", labels: ["API", "Postgres"], edges: ["API → Postgres (writes)"] };

const grade: Grade = { score: 6, covered: ["a"], missing: ["b"], mistakes: ["c"] };
const improvement: Improvement = { improved: "Better.", corrections: [{ quote: "c", fix: "d" }] };
const post = (body: unknown, user = "u") => ({ method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID(), "x-test-user": user }, body: JSON.stringify(body) });

let env: Env;
let now: Date;
let calls: { grade: number; improve: number };
let fail: { grade: boolean; improve: boolean };
beforeEach(() => {
  env = testEnv(memoryDb(), { ANTHROPIC_API_KEY: "k" });
  now = new Date("2026-11-22T10:00:00Z");
  calls = { grade: 0, improve: 0 };
  fail = { grade: false, improve: false };
  bank.balance = 100;
  bank.spent = [];
});

const api = (over: Partial<Deps> = {}) => {
  const app = createApi({
    courses: [course, plain, quizOnly, huge, design],
    session: async (c) => ({ id: c.req.header("x-test-user") ?? "u", email: "u@x.com", name: "U", emailVerified: true }),
    grader: () => async () => { calls.grade++; if (fail.grade) throw new Error("boom"); return grade; },
    improver: () => async () => { calls.improve++; if (fail.improve) throw new Error("boom"); return improvement; },
    now: () => now,
    ...over,
  });
  return (path: string, init?: RequestInit) => app.request(path, init, env);
};

test("grade charges 2; 402 before the model call; refund on grader failure", async () => {
  const req = api();
  const ok = await req("/grade", post({ challengeId: "t:w1", answer: "x" }));
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual(grade);
  expect(bank.balance).toBe(98);

  fail.grade = true;
  const bad = await req("/grade", post({ challengeId: "t:w1", answer: "x" }));
  expect(bad.status).toBe(502);
  expect(await bad.json()).toMatchObject({ code: "ai_failed", refunded: true });
  expect(bank.balance).toBe(98);

  bank.balance = 1;
  const poor = await req("/grade", post({ challengeId: "t:w1", answer: "x" }));
  expect(poor.status).toBe(402);
  expect(await poor.json()).toMatchObject({ code: "insufficient_credits", cost: 2, balance: 1 });
  expect(calls.grade).toBe(2);
});

test("grade validates before charging", async () => {
  const req = api();
  expect((await req("/grade", post({ challengeId: "t:q", answer: "x" }))).status).toBe(400);
  expect((await req("/grade", post({ challengeId: "t:nope", answer: "x" }))).status).toBe(404);
  expect((await req("/grade", post({ challengeId: "t:w1", answer: "x", mockId: 5 }))).status).toBe(400);
  const big = await req("/grade", post({ challengeId: "h:w", answer: "x" }));
  expect(big.status).toBe(400);
  expect((await big.json()).code).toBe("too_large");
  expect((await req("/grade", post({ challengeId: "t:w1", answer: "x" }))).status).toBe(200);
  expect(bank.spent.map((s) => s.action)).toEqual(["grade"]);
  expect((await api({ grader: () => null })("/grade", post({ challengeId: "t:w1", answer: "x" }))).status).toBe(503);
});

test("mock debits 20 once; grades inside are free until the cap or expiry", async () => {
  const req = api();
  const res = await req("/mock", post({ courseId: "t" }));
  expect(res.status).toBe(200);
  const { mockId, expiresAt } = (await res.json()) as MockStart;
  expect(expiresAt).toBe("2026-11-22T10:20:00.000Z"); // 600 s + 10 min
  expect(bank.balance).toBe(80);

  const g = (body: object, user = "u") => req("/grade", post({ answer: "x", mockId, ...body }, user));
  expect((await g({ challengeId: "t:w2" })).status).toBe(200);
  expect((await g({ challengeId: "t:w1" })).status).toBe(200); // any written challenge of the course
  expect(bank.balance).toBe(80);
  expect(await (await g({ challengeId: "t:w2" })).json()).toMatchObject({ code: "mock_exhausted" }); // 2 x 1 boss question
  expect((await g({ challengeId: "t:w2" }, "other")).status).toBe(404);
  expect((await g({ challengeId: "p:w" })).status).toBe(404);

  const second = (await (await req("/mock", post({ courseId: "t" }))).json()) as MockStart;
  now = new Date("2026-11-22T10:21:00Z");
  const late = await req("/grade", post({ challengeId: "t:w2", answer: "x", mockId: second.mockId }));
  expect(late.status).toBe(410);
  expect(await late.json()).toMatchObject({ code: "mock_expired" });
  expect(bank.spent.map((s) => s.action)).toEqual(["mock", "mock"]);
});

test("mock: a failed first grade refunds the exam and closes it; later failures do not", async () => {
  const req = api();
  const start = async () => ((await (await req("/mock", post({ courseId: "t" }))).json()) as MockStart).mockId;
  const g = (mockId: string) => req("/grade", post({ challengeId: "t:w2", answer: "x", mockId }));

  fail.grade = true;
  const a = await start();
  const bad = await g(a);
  expect(bad.status).toBe(502);
  expect(await bad.json()).toMatchObject({ code: "ai_failed", refunded: true });
  expect(bad.headers.get("x-credits-balance")).toBe("100");
  expect((await g(a)).status).toBe(409); // closed

  fail.grade = false;
  const b = await start();
  expect((await g(b)).status).toBe(200);
  fail.grade = true;
  expect(await (await g(b)).json()).toMatchObject({ code: "ai_failed", refunded: false });
  expect(bank.balance).toBe(80);
});

test("mock needs a course with written challenges and a grader; 30 minutes without a mock block", async () => {
  const req = api();
  expect((await req("/mock", post({ courseId: "z" }))).status).toBe(400);
  expect((await api({ grader: () => null })("/mock", post({ courseId: "p" }))).status).toBe(503);
  expect(bank.spent).toEqual([]);
  const res = await req("/mock", post({ courseId: "p" }));
  expect(res.status).toBe(200);
  expect(Date.parse((await res.json()).expiresAt) - now.getTime()).toBe(40 * 60_000); // 30 min + grace
});

test("mock: unknown course and no grader", async () => {
  const req = api();
  expect((await req("/mock", post({ courseId: "nope" }))).status).toBe(404);
  expect((await api({ grader: () => null })("/mock", post({ courseId: "t" }))).status).toBe(503);
  expect(bank.spent).toEqual([]);
});

test("improve charges 3, saves into the answer; a second improve is 409", async () => {
  const req = api();
  const save = async (extra: object) => (await (await req("/answers", post({ challengeId: "t:w1", levelId: "t:l1", prompt: "P1", answer: "mine", source: "typed", ...extra }))).json()) as SavedAnswer;
  const a = await save({ grade });
  const res = await req(`/answers/${a.id}/improve`, post({}));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(improvement);
  expect(bank.balance).toBe(97);
  const [stored] = (await (await req("/answers?challengeId=t:w1", { headers: { "x-test-user": "u" } })).json()) as SavedAnswer[];
  expect(stored.grade).toEqual({ ...grade, ...improvement });

  expect((await req(`/answers/${a.id}/improve`, post({}))).status).toBe(409);
  expect((await req(`/answers/${(await save({ selfScore: 5 })).id}/improve`, post({}))).status).toBe(409);
  expect((await req(`/answers/${a.id}/improve`, post({}, "other"))).status).toBe(404);

  fail.improve = true;
  const b = await save({ grade });
  const bad = await req(`/answers/${b.id}/improve`, post({}));
  expect(bad.status).toBe(502);
  expect(await bad.json()).toMatchObject({ refunded: true });
  expect(bank.balance).toBe(97);
  expect(calls.improve).toBe(2);
});

test("parseGrade reads old saved grades (improved inline) and new ones", () => {
  expect(parseGrade({ ...grade, improved: "Old." })).toEqual({ ...grade, improved: "Old." });
  expect(parseGrade(grade)).toEqual(grade);
  expect(parseGrade({ ...grade, ...improvement })).toEqual({ ...grade, ...improvement });
  expect(parseGrade({ ...grade, corrections: [{ quote: 1 }] })).toBeNull();
  expect(parseGrade({ ...grade, improved: 3 })).toBeNull();
});

test("board grades: every check runs before the charge", async () => {
  const req = api();
  const g = (body: object) => req("/grade", post({ challengeId: "d:b1", answer: "", board: shot, ...body }, "board"));
  const bad = [
    { board: { ...shot, mime: "image/jpeg" } },
    { board: { ...shot, image: "not base64!" } },
    { board: { ...shot, image: webp } }, // a WebP sent as PNG
    { board: { ...shot, image: Buffer.concat([PNG, Buffer.alloc(1.5 * 1024 * 1024)]).toString("base64") } },
    { board: { ...shot, labels: Array(301).fill("x") } },
    { board: { ...shot, edges: ["x".repeat(301)] } },
    { board: "x" },
    { challengeId: "d:w" }, // not a board challenge
    { answer: "n".repeat(16_001) },
    { board: undefined }, // nothing drawn and no notes
  ];
  for (const b of bad) expect((await g(b)).status, JSON.stringify(b).slice(0, 60)).toBe(400);
  expect(bank.spent).toEqual([]);
  expect(calls.grade).toBe(0);

  expect((await g({})).status).toBe(200);
  expect((await g({ board: { ...shot, mime: "image/webp", image: webp } })).status).toBe(200);
  expect((await g({ board: undefined, answer: "n".repeat(16_000) })).status).toBe(200); // notes only, at the board limit
  expect((await req("/grade", post({ challengeId: "d:w", answer: "n".repeat(8001) }, "board"))).status).toBe(400);
  expect(calls.grade).toBe(3);
});

test("a board grade sends the image and the board text to Claude and returns the rubric", async () => {
  const sent: { system: string; messages: { content: unknown }[]; output_config: { format: { schema: { required: string[] } } } }[] = [];
  const rubric = [{ area: "requirements", score: 6, note: "No scale numbers." }, { area: "data", score: 11.6, note: "One table." }];
  const client = { beta: { messages: { create: async (p: (typeof sent)[number]) => {
    sent.push(p);
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ ...grade, rubric }) }] };
  } } } } as unknown as Anthropic;
  const req = api({ grader: () => claudeGrader("k", client) });

  const res = await req("/grade", post({ challengeId: "d:b1", answer: "Functional: share lists", board: shot }, "claude"));
  expect(res.status).toBe(200);
  expect((await res.json()).rubric).toEqual([rubric[0], { ...rubric[1], score: 10 }]);
  const [image, text] = sent[0].messages[0].content as [unknown, { text: string }];
  expect(image).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: png } });
  expect(text.text).toContain("<answer>\nFunctional: share lists\n</answer>");
  expect(text.text).toContain("<board_text>\nLabels:\n- API\n- Postgres\nArrows:\n- API → Postgres (writes)\n</board_text>");
  expect(sent[0].system).toContain("A missed core key point is a mistake.");
  expect(sent[0].system).toContain("including text written on the board");
  expect(sent[0].output_config.format.schema.required).toContain("rubric");

  await req("/grade", post({ challengeId: "d:b1", answer: "Notes only" }, "claude")); // nothing drawn: the design rubric, text only
  expect(typeof sent[1].messages[0].content).toBe("string");
  expect(sent[1].output_config.format.schema.required).toContain("rubric");
  await req("/grade", post({ challengeId: "d:w", answer: "x" }, "claude"));
  expect(sent[2].output_config.format.schema.required).not.toContain("rubric");
});

test("parseGrade keeps a bounded rubric", () => {
  const row = { area: "api", score: 7, note: "No pagination." };
  expect(parseGrade({ ...grade, rubric: [row] })).toEqual({ ...grade, rubric: [row] });
  expect(parseGrade({ ...grade, rubric: [{ ...row, score: -3.2 }] })?.rubric).toEqual([{ ...row, score: 0 }]);
  expect(parseGrade({ ...grade, rubric: [{ ...row, note: "x".repeat(900) }] })?.rubric).toEqual([{ ...row, note: "x".repeat(600) }]);
  for (const bad of [[{ ...row, area: "ux" }], [{ ...row, score: "7" }], [{ ...row, note: 7 }], Array(6).fill(row), "api"]) {
    expect(parseGrade({ ...grade, rubric: bad })).toBeNull();
  }
});

test("mock: a boss level with board challenges serves one, so the exam holds two grades", async () => {
  expect(mockQuestions(design)).toBe(1);
  const req = api();
  const start = async () => ((await (await req("/mock", post({ courseId: "d" }, "mock"))).json()) as MockStart).mockId;
  const mockId = await start();
  const g = (id: string) => req("/grade", post({ challengeId: "d:b2", answer: "", board: shot, mockId: id }, "mock"));
  expect((await g(mockId)).status).toBe(200);
  expect((await g(mockId)).status).toBe(200);
  expect(await (await g(mockId)).json()).toMatchObject({ code: "mock_exhausted" });
  fail.grade = true;
  expect(await (await g(await start())).json()).toMatchObject({ code: "ai_failed", refunded: true }); // first grade of one question
});

test("improve refuses board answers before charging", async () => {
  const req = api();
  const a = (await (await req("/answers", post({ challengeId: "d:b1", levelId: "d:boss", prompt: "Design A", answer: "", source: "typed", grade, board: { elements: [] } }, "improve"))).json()) as SavedAnswer;
  expect((await req(`/answers/${a.id}/improve`, post({}, "improve"))).status).toBe(400);
  expect(bank.spent).toEqual([]);
});
