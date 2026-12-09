import { en } from "./en";
import { es } from "./es";

/** Each language by its own name, as the picker shows it. A new language is a folder plus one entry here and in DICTS. */
export const LANGS = { en: "English", es: "Español" } as const;
export type Lang = keyof typeof LANGS;
const DICTS: Record<Lang, typeof en> = { en, es };
const KEY = "ql.lang";

const known = (s: string | null | undefined): s is Lang => !!s && Object.hasOwn(LANGS, s);

/** The saved choice, else the device language ("es-MX" → es), else English. */
export function pick(saved: string | null, device: string | undefined): Lang {
  if (known(saved)) return saved;
  const base = device?.split("-")[0].toLowerCase();
  return known(base) ? base : "en";
}

function saved(): string | null {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

// Tests assert English copy whatever the machine's locale.
export const lang: Lang = import.meta.env?.MODE === "test" ? "en" : pick(saved(), typeof navigator === "undefined" ? undefined : navigator.language);
/** Language for generated courses: the one picked in Profile, else the device's as is (any language, region kept). */
export const courseLang = known(saved()) ? lang
  : typeof navigator !== "undefined" && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(navigator.language) ? navigator.language : "en";
/** For dates and numbers. English keeps day-month order. */
export const locale = lang === "en" ? "en-GB" : lang;
export const t = DICTS[lang];
if (typeof document !== "undefined") document.documentElement.lang = lang;

/** Saves the choice and reloads, since module-level labels read `t` once at import. */
export function setLang(l: Lang) {
  try { localStorage.setItem(KEY, l); } catch { /* private mode: applies to this load only */ }
  location.reload();
}
