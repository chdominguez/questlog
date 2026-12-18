import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Db } from "./db";
import type { Env, SessionUser } from "./api";

/** Tables keyed by user_id that existed before accounts; claimLegacy moves these only. */
const LEGACY = ["answers", "notes", "kv", "push_subscriptions", "reminders"] as const;
/** Every other per-user table with a user_id column (docs/design/questie.md 3.6). */
const OWNED = [
  "credit_ledger", "credit_balances", "billing_customers", "subscriptions", "course_opens", "uploads",
  "mock_sessions", "narration_unlocks", "flags", "device_tokens", "answer_boards",
] as const;
/** kv rows under '' that mark one-time claims; they never move. */
const MARKERS = "('claimed', 'claimed_local')";

/** Deletes every row the user owns (docs/design/questie.md 3.6), including rows still under ids they claimed. */
export function purgeUser(db: Db, user: string): void {
  db.tx((q) => {
    const ids = [user, ...q.all<{ old_id: string }>("SELECT old_id FROM legacy_claims WHERE user_id = ?", user).map((r) => r.old_id)];
    const marks = ids.map(() => "?").join(", ");
    for (const t of LEGACY) q.run(`DELETE FROM ${t} WHERE user_id IN (${marks})${t === "kv" ? ` AND NOT (user_id = '' AND key IN ${MARKERS})` : ""}`, ...ids);
    const courses = "SELECT id FROM user_courses WHERE owner_id = ?";
    q.run(`DELETE FROM course_opens WHERE course_id IN (${courses})`, user);
    q.run("DELETE FROM user_courses WHERE owner_id = ?", user);
    q.run("DELETE FROM job_events WHERE job_id IN (SELECT id FROM jobs WHERE user_id = ?)", user);
    q.run("DELETE FROM jobs WHERE user_id = ?", user);
    for (const t of OWNED) q.run(`DELETE FROM ${t} WHERE user_id = ?`, user);
    q.run("DELETE FROM legacy_claims WHERE user_id = ?", user);
    q.run("DELETE FROM apikey WHERE referenceId = ?", user); // Better Auth does not cascade these
  });
}

/** <mediaRoot>/_uploads/<id>: a builder upload until its build, at most 24 h; the "_" fails COURSE_DIR, so /media never serves it. */
export const uploadPath = (env: Pick<Env, "MEDIA_DIR" | "DB_PATH">, id: string) => join(env.MEDIA_DIR ?? join(dirname(env.DB_PATH), "media"), "_uploads", id);

/** Deletes one upload's file and its row. False when the delete failed (the row stays). */
export async function dropFile(env: Env, u: { id: string; file_id: string }): Promise<boolean> {
  try { await rm(uploadPath(env, u.file_id), { force: true }); } catch (e) { console.error("file delete failed:", e); return false; }
  env.DB.tx((q) => q.run("DELETE FROM uploads WHERE id = ?", u.id));
  return true;
}

/** Account deletion: the user's uploads go now; one that fails loses its owner and waits for the 24 h sweep. */
export async function deleteUserFiles(env: Env, user: string): Promise<void> {
  for (const u of env.DB.tx((q) => q.all<{ id: string; file_id: string }>("SELECT id, file_id FROM uploads WHERE user_id = ?", user))) {
    if (!(await dropFile(env, u))) env.DB.tx((q) => q.run("UPDATE uploads SET user_id = '' WHERE id = ?", u.id));
  }
}

const done = new Set<string>();

/**
 * Attaches pre-account rows to this user, once per user per process (legacy_claims makes it idempotent across restarts):
 * the verified email key, plus "local" and "" for the first account ever. Rows that would collide on a key stay where they are.
 */
export function claimLegacy(db: Db, u: SessionUser): void {
  if (done.has(u.id)) return;
  db.tx((q) => {
    const candidates = u.emailVerified ? [u.email.toLowerCase()] : [];
    const first = q.run("INSERT OR IGNORE INTO kv (user_id, key, value, updated_at) VALUES ('', 'claimed_local', ?, 0)", JSON.stringify(u.id));
    if (first) candidates.push("local", "");
    const now = new Date().toISOString();
    for (const old of candidates) {
      if (!q.run("INSERT OR IGNORE INTO legacy_claims (old_id, user_id, claimed_at) VALUES (?, ?, ?)", old, u.id, now)) continue;
      for (const t of LEGACY) {
        q.run(`UPDATE OR IGNORE ${t} SET user_id = ? WHERE user_id = ?${t === "kv" ? ` AND NOT (user_id = '' AND key IN ${MARKERS})` : ""}`, u.id, old);
      }
    }
  });
  done.add(u.id);
}

/** Legacy ids this user claimed, for /me.aliases. */
export const aliasesOf = (db: Db, user: string): string[] =>
  db.tx((q) => q.all<{ old_id: string }>("SELECT old_id FROM legacy_claims WHERE user_id = ? ORDER BY old_id", user).map((r) => r.old_id));
