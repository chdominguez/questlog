import type { Action, Credits, LedgerRow } from "../../shared/api-types";
import { locale, t } from "../i18n";

/** An active or past-due plan on any provider. */
export const live = (c: Credits) => c.subscription?.status === "active" || c.subscription?.status === "past_due";

export const num = (n: number) => n.toLocaleString(locale);
export const price = (cents: number) => new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(cents / 100);
export const day = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: "2-digit", month: "short" });
export const month = (iso: string) => new Date(iso).toLocaleDateString(locale, { month: "long", year: "numeric" });

/** What a cost button shows after its label: the cost, "Free", or nothing when billing is off. */
export function costOf(c: Credits | null | undefined, action: Action, free?: boolean): { text: string | null; cost: number; confirm: boolean } {
  if (!c) return { text: null, cost: 0, confirm: false };
  if (free) return { text: t.common.free, cost: 0, confirm: false };
  const cost = c.costs[action];
  return { text: String(cost), cost, confirm: cost >= c.confirmAt };
}

const COURSE = new Set<Action | null>(["course_topic", "course_files", "course_web"]);
const GROUPED = new Set<Action | null>(["grade", "board_grade", "improve", "ask"]);
const REFUND = (a: Action): string => {
  const r = t.billing;
  return { course_topic: r.refundBuild, course_files: r.refundBuild, course_web: r.refundBuild, grade: r.refundGrading, board_grade: r.refundGrading, improve: r.refundGrading, narration: r.refundAudio, mock: r.refundMock, ask: r.refundQuestion }[a];
};

function labelOf(r: LedgerRow): string {
  const b = t.billing;
  switch (r.kind) {
    case "plan_grant": return b.monthlyCredits;
    case "plan_expire": return b.planReset;
    case "pack": return b.topUpLine;
    case "store_refund": case "stripe_refund": return b.purchaseReversed;
    case "free_refund": return b.freeCourseRestored;
    case "refund": return r.action ? REFUND(r.action) : b.refund;
    case "adjust": return b.adjustment;
  }
  if (COURSE.has(r.action)) return r.label ? b.course(r.label) : b.courseBuild;
  if (r.action === "grade") return b.grade;
  if (r.action === "board_grade") return b.boardGrade;
  if (r.action === "improve") return b.strongerAnswer;
  if (r.action === "ask") return b.question;
  if (r.action === "mock") return r.label ? b.mockOf(r.label) : b.mock;
  return r.label ? b.narrationOf(r.label) : b.narration;
}

export interface Line { key: string; at: string; label: string; delta: number; free: boolean }

/** Ledger rows as display lines; same-day grade, whiteboard grade, stronger-answer and question spends collapse into "Grade × 6". */
export function lines(rows: LedgerRow[]): Line[] {
  const out: (Line & { group?: string; n: number })[] = [];
  for (const r of rows) {
    const group = r.kind === "spend" && GROUPED.has(r.action) ? `${r.action}:${r.createdAt.slice(0, 10)}` : undefined;
    const prev = out[out.length - 1];
    if (group && prev?.group === group) {
      prev.n++;
      prev.delta += r.delta;
      prev.label = `${labelOf(r)} × ${prev.n}`;
      continue;
    }
    out.push({ key: r.id, at: r.createdAt, label: labelOf(r), delta: r.delta, free: r.kind === "free_course", group, n: 1 });
  }
  return out.map(({ key, at, label, delta, free }) => ({ key, at, label, delta, free }));
}

/** "+500", "−150" (minus sign), "Free". */
export const signed = (l: Pick<Line, "delta" | "free">) => (l.free ? t.common.free : l.delta > 0 ? `+${num(l.delta)}` : l.delta < 0 ? `−${num(-l.delta)}` : "0");
