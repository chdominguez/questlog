// Loaded with React.lazy so Excalidraw stays out of the main bundle.
import { useEffect, useRef, useState } from "react";
import { Button, Excalidraw, exportToBlob, MainMenu } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { CornersIn, CornersOut } from "@phosphor-icons/react";
import type { BoardShot } from "../../shared/api-types";
import { API_BASE } from "../platform";
import { t } from "../i18n";
import { isDark, onTheme } from "../ui/theme";
import { fitImage, live, loadDraft, saveDraft, type Draft, type Elements } from "./boardScene";

// Fonts come from the app itself (vite.config.ts copies them into the build), never from Excalidraw's CDN fallback.
// Absolute, so it also resolves under the capacitor:// scheme the iOS app runs on.
// The native apps ship without Xiaolai (CJK): Excalidraw tries each path in turn, so it comes from the server.
const assets = import.meta.env.DEV ? "/node_modules/@excalidraw/excalidraw/dist/prod/" : `${import.meta.env.BASE_URL}excalidraw/`;
const local = new URL(assets, location.href).href;
Object.assign(window, { EXCALIDRAW_ASSET_PATH: API_BASE ? [local, `${API_BASE}/excalidraw/`] : local });

/** The board as the grader sees it, light whatever the app theme. Null when nothing is drawn or it can't get under 1.5 MB. */
export async function snapshot(elements: Elements): Promise<Pick<BoardShot, "image" | "mime"> | null> {
  const els = live(elements);
  if (!els.length) return null;
  const blob = await fitImage((mimeType, maxWidthOrHeight) => exportToBlob({
    elements: els, files: null, mimeType, quality: 0.8, maxWidthOrHeight,
    appState: { exportBackground: true, viewBackgroundColor: "#ffffff", exportWithDarkMode: false },
  }));
  const mime = blob?.type;
  if (!blob || (mime !== "image/png" && mime !== "image/webp")) return null;
  const url = await new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(r.result as string);
    r.onerror = () => fail(r.error);
    r.readAsDataURL(blob);
  });
  return { image: url.slice(url.indexOf(",") + 1), mime };
}

const versionOf = (els: Elements) => els.reduce((n, e) => n + e.version, 0);

export default function Board({ initial, draft, readOnly = false, onChange }: {
  initial?: Elements;
  /** Autosave of the board in progress. */
  draft?: Draft;
  readOnly?: boolean;
  onChange?: (elements: Elements) => void;
}) {
  const [dark, setDark] = useState(isDark);
  useEffect(() => onTheme(() => setDark(isDark())), []);
  const [full, setFull] = useState(false);
  const [initialData] = useState(() => ({ elements: initial ?? (draft && loadDraft(draft)) ?? [], scrollToContent: true }));
  const saved = useRef(versionOf(initialData.elements));
  const pending = useRef<Elements | null>(null);
  const timer = useRef(0);

  const flush = () => {
    clearTimeout(timer.current);
    if (draft && pending.current) saveDraft(draft, pending.current);
    pending.current = null;
  };
  // Write before the answer is saved: that save drops the draft, and a late write would bring it back.
  useEffect(() => { if (readOnly) flush(); }, [readOnly]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => flush, []); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (elements: Elements) => {
    onChange?.(elements);
    const v = versionOf(elements); // onChange also fires on scroll and zoom
    if (!draft || readOnly || v === saved.current) return;
    saved.current = v;
    pending.current = elements;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 600);
  };

  return (
    <div className={`wab-in${full ? " full" : ""}`}>
      <Excalidraw
        initialData={initialData}
        theme={dark ? "dark" : "light"}
        viewModeEnabled={readOnly}
        UIOptions={{ tools: { image: false } }}
        aiEnabled={false}
        onChange={change}
        renderTopRightUI={() => (
          <Button onSelect={() => setFull(!full)} selected={full} aria-label={t.answers.fullScreen} aria-pressed={full}>
            {full ? <CornersIn aria-hidden /> : <CornersOut aria-hidden />}
          </Button>
        )}
      >
        <MainMenu>
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.DefaultItems.Help />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
