import { expect, test } from "vitest";
import type { SavedAnswer } from "./api-types";
import { toMarkdown } from "./export";

const a = (id: string, challengeId: string, levelId: string, prompt: string, createdAt: string, extra: Partial<SavedAnswer> = {}): SavedAnswer =>
  ({ id, challengeId, levelId, prompt, answer: `resp ${id}`, source: "typed", createdAt, ...extra });

test("groups by level title, uses the prompt as heading, oldest attempt first, custom date", () => {
  const newestFirst = [
    a("3", "c2", "l2", "What is Z?", "2026-11-10T12:00:00Z", { selfScore: 6 }),
    a("2", "c1", "l1", "What is X?\n\n```ts\nx()\n```", "2026-11-10T11:00:00Z", { grade: { score: 8, covered: [], missing: ["m"], mistakes: [], improved: "better" } }),
    a("1", "c1", "l1", "What is X?\n\n```ts\nx()\n```", "2026-11-10T10:00:00Z", { source: "dictated" }),
  ];
  const md = toMarkdown(newestFirst, [{ id: "l1", title: "One" }, { id: "l2", title: "Two" }], (iso) => `T${iso.slice(11, 13)}`);
  expect(md.indexOf("## One")).toBeLessThan(md.indexOf("## Two"));
  expect(md).toContain("### What is X?\n\n```ts\nx()\n```");
  expect(md.indexOf("resp 1")).toBeLessThan(md.indexOf("resp 2"));
  expect(md).toContain("#### T10 · dictated · ungraded");
  expect(md).toContain("#### T11 · typed · 8/10");
  expect(md).toContain("#### T12 · typed · 6/10 (self-rated)");
  expect(md).toContain("- m");
});
