import { t } from "../i18n";
import type { Result } from "./store";

/** Self-rating buttons in key order (1-4). Easy is an "ok" that schedules like FSRS Easy. */
export const FLASH_RATINGS: { label: string; result: Result; easy?: boolean }[] = [
  { label: t.engine.flashRatings[0], result: "miss" },
  { label: t.engine.flashRatings[1], result: "partial" },
  { label: t.engine.flashRatings[2], result: "ok" },
  { label: t.engine.flashRatings[3], result: "ok", easy: true },
];

export const ratingForKey = (key: string) => FLASH_RATINGS[Number(key) - 1];
