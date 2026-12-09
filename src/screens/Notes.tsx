import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import type { Note } from "../../shared/api-types";
import type { Course } from "../course/registry";
import { ApiError, createNote, deleteNote, getNote, listNotes, updateNote } from "../answers/api";
import { fmtDate } from "../answers/text";
import { Hud } from "../engine/Hud";
import { Md } from "../ui/Md";
import { go, href } from "../ui/route";
import "../answers/answers.css";
import "./screens.css";
import "./notes.css";
import { t } from "../i18n";

export function NotesScreen({ course }: { course: Course }) {
  const [all, setAll] = useState<Note[] | null>(null);
  const [shown, setShown] = useState<Note[] | null>(null);
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [error, setError] = useState(false);

  const mine = (xs: Note[]) => xs.filter((n) => !n.courseId || n.courseId === course.id); // unassigned notes show everywhere
  useEffect(() => { listNotes().then((xs) => setAll(mine(xs)), () => setError(true)); }, [course.id]);
  useEffect(() => {
    if (!q.trim() && !tag) { setShown(all); return; }
    let live = true;
    const t = setTimeout(() => listNotes(q.trim(), tag).then((xs) => live && setShown(mine(xs)), () => live && setError(true)), 200);
    return () => { live = false; clearTimeout(t); };
  }, [q, tag, all]);
  const tags = useMemo(() => [...new Set((all ?? []).flatMap((n) => n.tags))].sort(), [all]);

  return (
    <>
    <Hud />
    <div className="scr">
      <div className="scr-head">
        <a className="back" href={href.map(course.id)} aria-label={course.title}><ArrowLeft aria-hidden /></a>
        <h1>{t.screens.notes.title}</h1>
        <a className="btn" href={href.notes(course.id, "new")}>{t.screens.notes.newNote}</a>
      </div>
      <input className="scr-input" type="search" placeholder={t.screens.notes.search} aria-label={t.screens.notes.search} value={q} onChange={(e) => setQ(e.target.value)} />
      {tags.length > 0 && (
        <div className="note-tags" role="group" aria-label={t.screens.notes.tags}>
          {tags.map((t) => (
            <button key={t} type="button" className="tag note-chip" aria-pressed={tag === t} onClick={() => setTag(tag === t ? "" : t)}>{t}</button>
          ))}
        </div>
      )}
      {error && <p className="scr-empty" role="alert">{t.screens.notes.couldntLoad}</p>}
      {shown?.length === 0 && <p className="scr-empty">{t.screens.notes.none}</p>}
      <ul className="note-list">
        {shown?.map((n) => (
          <li key={n.id}>
            <a className="card note-item" href={href.notes(course.id, n.id)}>
              <b>{n.title}</b>
              <span className="note-meta">
                {n.tags.map((t) => <span key={t} className="tag">{t}</span>)}
                <time dateTime={n.updatedAt}>{fmtDate(n.updatedAt)}</time>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
    </>
  );
}

const splitTags = (s: string) => s.split(",").map((t) => t.trim()).filter(Boolean);

export function NoteScreen({ course, id }: { course: Course; id: string }) {
  const isNew = id === "new";
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "missing" | "error">(isNew ? "ready" : "loading");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const loaded = useRef<string | null>(null);

  useEffect(() => {
    if (isNew || loaded.current === id) return; // just created: the form already holds it
    let live = true;
    getNote(id).then((n) => {
      if (!live) return;
      loaded.current = n.id;
      setTitle(n.title); setTags(n.tags.join(", ")); setBody(n.body); setStatus("ready");
    }, (e) => live && setStatus(e instanceof ApiError && e.status === 404 ? "missing" : "error"));
    return () => { live = false; };
  }, [id, isNew]);

  async function save() {
    if (!title.trim() || busy || status !== "ready") return;
    setBusy(true);
    const input = { title, body, tags: splitTags(tags), courseId: course.id };
    try {
      const n = isNew ? await createNote(input) : await updateNote(id, input);
      loaded.current = n.id;
      setNotice(t.common.saved);
      if (isNew) location.replace(href.notes(course.id, n.id));
    } catch (e) {
      setNotice(e instanceof ApiError && e.status === 400 ? e.message : t.common.couldntSave);
    } finally {
      setBusy(false);
    }
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveRef.current(); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  async function remove() {
    if (!confirm(t.screens.notes.deleteConfirm)) return;
    try { await deleteNote(id); go(href.notes(course.id)); } catch { setNotice(t.screens.notes.couldntDelete); }
  }

  const edit = (set: (v: string) => void) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    set(e.target.value);
    setNotice("");
  };

  return (
    <>
    <Hud />
    <div className="scr">
      <div className="scr-head">
        <a className="back" href={href.notes(course.id)} aria-label={t.screens.notes.title}><ArrowLeft aria-hidden /></a>
        <h1>{isNew ? t.screens.notes.newNote : t.screens.notes.note}</h1>
      </div>
      {status === "missing" && <p className="scr-empty">{t.screens.notes.notFound}</p>}
      {status === "error" && <p className="scr-empty" role="alert">{t.screens.notes.couldntLoadNote}</p>}
      {status === "ready" && (
        <form className="note-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <input className="scr-input note-title" aria-label={t.screens.notes.titleLabel} placeholder={t.screens.notes.titleLabel} maxLength={200} value={title} onChange={edit(setTitle)} />
          <div className="note-row">
            <input className="scr-input" aria-label={t.screens.notes.tags} placeholder={t.screens.notes.tagsHint} value={tags} onChange={edit(setTags)} />
          </div>
          <div className="note-tags" role="group" aria-label={t.screens.notes.view}>
            <button type="button" className="tag note-chip" aria-pressed={!preview} onClick={() => setPreview(false)}>{t.screens.notes.edit}</button>
            <button type="button" className="tag note-chip" aria-pressed={preview} onClick={() => setPreview(true)}>{t.screens.notes.preview}</button>
          </div>
          {preview
            ? <div className="card note-preview"><Md text={body} /></div>
            : <textarea className="scr-input note-body" aria-label={t.screens.notes.body} maxLength={100_000} value={body} onChange={edit(setBody)} />}
          {notice && <p className="wa-notice" role="status">{notice}</p>}
          <div className="wa-actions">
            <button type="submit" className="btn" disabled={busy || !title.trim()} aria-keyshortcuts="Control+S Meta+S">{t.screens.notes.saveNote}</button>
            {!isNew && <button type="button" className="btn ghost" onClick={remove}>{t.screens.notes.deleteNote}</button>}
          </div>
        </form>
      )}
    </div>
    </>
  );
}
