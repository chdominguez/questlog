import { Hono, type Context } from "hono";
import type { BoardShot, Grade, InterviewTurn, MockStart } from "../shared/api-types";
import { courseOf, type Course } from "../src/course/registry";
import { MAX_ANSWER, MAX_BOARD_ANSWER, qualified, str, type App, type Deps } from "./api";
import { findCourse, GRADER_MAX_CHARS, graderChars } from "./courses";
import type { Db } from "./db";
import { balance, charge, metered, refund } from "./credits";
import { err } from "./errors";
import { parseGrade, parseImprovement, strList, type GradeInput } from "./grader";
import { registerSweep } from "./jobs";

const MOCK_GRACE_MS = 10 * 60_000;
const MOCK_SECONDS = 30 * 60; // courses without a mock block (src/screens/Mock.tsx uses the same)

/** Deps courses (static, or test fixtures) first, then user courses under the access rule. */
export const courseFor = async ({ courses }: Deps, db: Db, user: string, id: string): Promise<Course | null> =>
  courses.find((x) => x.id === id) ?? (await findCourse(db, id, user));

const writtenIn = (course: Course | null, id: string) => {
  const ch = course?.levels.flatMap((l) => l.challenges).find((x) => x.id === id);
  return ch?.type === "written" ? ch : ch ? 400 : 404;
};

/** The written challenge with this qualified id as grader input, or the status to answer with. */
async function written(deps: Deps, c: Context<App>, id: string, answer: string, board?: BoardShot): Promise<GradeInput | 400 | 404 | 413> {
  const course = await courseFor(deps, c.env.DB, c.get("user"), courseOf(id));
  const ch = writtenIn(course, id);
  if (typeof ch === "number") return ch;
  if (graderChars(ch, course!.grader?.persona) > GRADER_MAX_CHARS) return 413; // stored before the PUT check, or a bundled course
  return {
    prompt: ch.prompt, model: ch.model, keyPoints: ch.keyPoints, answer, lang: course!.lang, persona: course!.grader?.persona,
    ...(course!.speech && { answerLang: course!.speech }),
    ...(ch.board && { board: board ?? null }),
  };
}

/** Whether this qualified id is a board challenge of a course the user can open. */
export async function isBoard(deps: Deps, c: Context<App>, id: string): Promise<boolean> {
  const ch = writtenIn(await courseFor(deps, c.env.DB, c.get("user"), courseOf(id)), id);
  return typeof ch === "object" && !!ch.board;
}

const BOARD_BYTES = 1.5 * 1024 * 1024; // decoded; src/answers/board.ts keeps the snapshot under it
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isType = (bytes: Buffer, mime: BoardShot["mime"]) => mime === "image/png"
  ? bytes.subarray(0, 8).equals(PNG)
  : bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";

/** The board snapshot of a grade request, or what is wrong with it. */
function parseBoard(v: unknown): BoardShot | string {
  const b = (v ?? {}) as Record<string, unknown>;
  if (b.mime !== "image/png" && b.mime !== "image/webp") return "Board image must be PNG or WebP";
  if (typeof b.image !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(b.image)) return "Invalid board image";
  const bytes = Buffer.from(b.image, "base64");
  if (bytes.length > BOARD_BYTES) return "Board image must be under 1.5 MB";
  if (!isType(bytes, b.mime)) return "Board image is not a valid PNG or WebP";
  if (!strList(b.labels, 300, 300) || !strList(b.edges, 300, 300)) return "Up to 300 labels and arrows of 300 characters";
  return { image: b.image, mime: b.mime, labels: b.labels, edges: b.edges };
}

const turns = (v: unknown): v is InterviewTurn[] =>
  Array.isArray(v) && v.length <= 12 && v.every((t) => !!t && typeof t === "object" && str(t.q, 300, 1) && str(t.a, 400, 1));

/** Questions a mock serves: one board challenge of the boss level, else its written challenges, else up to 8 from all levels (src/answers/mock.ts). */
export function mockQuestions(course: Course): number {
  const w = (l: Course["levels"][number]) => l.challenges.filter((x) => x.type === "written").length;
  const boss = course.levels.find((l) => l.boss);
  if (boss?.challenges.some((x) => x.type === "written" && x.board)) return 1;
  return (boss && w(boss)) || Math.min(8, course.levels.reduce((n, l) => n + w(l), 0));
}

// Expired mock exams are never read again (a grade past expires_at is 410).
registerSweep(async ({ db }) => { db.tx((q) => q.run("DELETE FROM mock_sessions WHERE expires_at < ?", new Date(Date.now() - 86_400_000).toISOString())); });

type MockRow = { user_id: string; course_id: string; spend_id: string | null; grades_left: number; expires_at: string };

/** POST /grade, /answers/:id/improve, /mock, /interview. */
export function gradingRoutes(deps: Deps): Hono<App> {
  const body = async (c: Context<App>) => ((await c.req.json().catch(() => undefined)) ?? {}) as Record<string, unknown>;
  const notConfigured = (c: Context<App>) => err(c, 503, "not_configured", { feature: "grader" }, "Grader not configured (missing ANTHROPIC_API_KEY)");

  return new Hono<App>()
    .post("/grade", async (c) => {
      const grade = deps.grader(c.env);
      if (!grade) return notConfigured(c);
      const b = await body(c);
      if (!qualified(b.challengeId)) return err(c, 400, "invalid_request", {}, "Invalid challengeId");
      const board = b.board === undefined ? undefined : parseBoard(b.board);
      if (typeof board === "string") return err(c, 400, "invalid_request", {}, board);
      if (typeof b.answer !== "string") return err(c, 400, "invalid_request", {}, "Invalid answer");
      if (b.mockId !== undefined && !str(b.mockId, 100, 1)) return err(c, 400, "invalid_request", {}, "Invalid mockId");
      const input = await written(deps, c, b.challengeId, b.answer, board);
      if (input === 404) return err(c, 404, "not_found", {}, "Unknown challenge");
      if (input === 400) return err(c, 400, "invalid_request", {}, "Not a written challenge");
      if (input === 413) return err(c, 400, "too_large", {}, "Challenge too long to grade");
      if (board && input.board === undefined) return err(c, 400, "invalid_request", {}, "Not a board challenge");
      // Board challenges take longer notes, and none at all when something is drawn.
      const [min, max] = [board ? 0 : 1, input.board === undefined ? MAX_ANSWER : MAX_BOARD_ANSWER];
      if (!str(b.answer, max, min)) return err(c, 400, "invalid_request", {}, min ? `Answer must be 1 to ${max} characters` : `Notes must be at most ${max} characters`);
      const run = async () => c.json(await grade(input));
      if (b.mockId === undefined) return charge(c, input.board === undefined ? "grade" : "board_grade", b.challengeId, run);

      const now = deps.now().toISOString();
      const db = c.env.DB, user = c.get("user");
      const mock = db.tx((q) => {
        const m = q.get<MockRow>("SELECT user_id, course_id, spend_id, grades_left, expires_at FROM mock_sessions WHERE id = ?", b.mockId);
        if (!m || m.user_id !== user || m.course_id !== courseOf(b.challengeId as string)) return 404;
        if (m.expires_at <= now) return 410;
        if (m.grades_left <= 0) return 409;
        q.run("UPDATE mock_sessions SET grades_left = grades_left - 1 WHERE id = ?", b.mockId);
        return m;
      });
      if (mock === 404) return err(c, 404, "not_found", {}, "Unknown mock exam");
      if (mock === 410) return err(c, 410, "mock_expired", {}, "Mock exam expired");
      if (mock === 409) return err(c, 409, "mock_exhausted", {}, "No grades left in this mock exam");
      try { return await run(); } catch (e) {
        console.error("mock grade failed:", e);
        // The exam's first grade failed: refund the mock and close the session. Later failures retry free inside it.
        const course = await courseFor(deps, db, user, mock.course_id);
        const first = !!course && !!mock.spend_id && mock.grades_left === 2 * mockQuestions(course);
        const closed = first && db.tx((q) => q.run("UPDATE mock_sessions SET grades_left = 0, spend_id = NULL WHERE id = ? AND spend_id = ?", b.mockId, mock.spend_id)) === 1;
        const refunded = closed && refund(db, mock.spend_id!, "ai_failed");
        if (metered(c.env)) c.header("x-credits-balance", String(balance(db, user).total));
        return err(c, 502, "ai_failed", { refunded }, "Grader failed");
      }
    })
    .post("/answers/:id/improve", async (c) => {
      const improve = deps.improver(c.env);
      if (!improve) return notConfigured(c);
      const id = c.req.param("id");
      const row = await c.env.DB.prepare("SELECT challenge_id, answer, grade FROM answers WHERE id = ? AND user_id = ?")
        .bind(id, c.get("user")).first<{ challenge_id: string; answer: string; grade: string | null }>();
      if (!row) return err(c, 404, "not_found", {}, "Answer not found");
      const grade = row.grade ? parseGrade(JSON.parse(row.grade)) : null;
      if (!grade) return err(c, 409, "invalid_request", {}, "Answer has no grade");
      if (grade.improved) return err(c, 409, "invalid_request", {}, "Answer already has a stronger answer");
      const input = await written(deps, c, row.challenge_id, row.answer);
      if (input === 404) return err(c, 404, "not_found", {}, "Unknown challenge");
      if (input === 400) return err(c, 400, "invalid_request", {}, "Not a written challenge");
      if (input === 413) return err(c, 400, "too_large", {}, "Challenge too long to grade");
      if (input.board !== undefined) return err(c, 400, "invalid_request", {}, "Board answers have no stronger answer");
      return charge(c, "improve", id, async () => {
        const out = parseImprovement(await improve({ ...input, grade }));
        if (!out) throw new Error("Invalid improver output");
        const saved: Grade = { ...grade, ...out };
        await c.env.DB.prepare("UPDATE answers SET grade = ? WHERE id = ? AND user_id = ?").bind(JSON.stringify(saved), id, c.get("user")).run();
        return c.json(out);
      });
    })
    .post("/interview", async (c) => {
      const ask = deps.interviewer(c.env);
      if (!ask) return notConfigured(c);
      const { challengeId, question, history } = await body(c);
      if (!qualified(challengeId)) return err(c, 400, "invalid_request", {}, "Invalid challengeId");
      if (!str(question, 300, 1)) return err(c, 400, "invalid_request", {}, "Question must be 1 to 300 characters");
      if (!turns(history)) return err(c, 400, "invalid_request", {}, "Up to 12 earlier questions and answers");
      const input = await written(deps, c, challengeId, "");
      if (input === 404) return err(c, 404, "not_found", {}, "Unknown challenge");
      if (input === 413) return err(c, 400, "too_large", {}, "Challenge too long to grade");
      if (input === 400 || input.board === undefined) return err(c, 400, "invalid_request", {}, "Not a board challenge");
      const { prompt, model, keyPoints, lang } = input;
      return charge(c, "ask", challengeId, async () =>
        c.json({ answer: (await ask({ prompt, model, keyPoints, lang, question, history })).slice(0, 400) }));
    })
    .post("/mock", async (c) => {
      if (!deps.grader(c.env)) return notConfigured(c);
      const b = await body(c);
      if (!str(b.courseId, 100, 1)) return err(c, 400, "invalid_request", {}, "Invalid courseId");
      const course = await courseFor(deps, c.env.DB, c.get("user"), b.courseId);
      if (!course) return err(c, 404, "not_found", {}, "Unknown course");
      const n = mockQuestions(course);
      if (!n) return err(c, 400, "invalid_request", {}, "Course has no written challenges");
      const seconds = course.mock?.seconds ?? MOCK_SECONDS;
      return charge(c, "mock", course.id, async (spendId) => {
        const now = deps.now();
        const start: MockStart = { mockId: crypto.randomUUID(), expiresAt: new Date(now.getTime() + seconds * 1000 + MOCK_GRACE_MS).toISOString() };
        await c.env.DB.prepare("INSERT INTO mock_sessions (id, user_id, course_id, spend_id, grades_left, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(start.mockId, c.get("user"), course.id, spendId, 2 * n, start.expiresAt, now.toISOString()).run();
        return c.json(start);
      });
    });
}
