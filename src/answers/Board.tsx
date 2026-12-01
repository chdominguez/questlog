// Loaded with React.lazy so Excalidraw stays out of the main bundle.
import { useEffect, useState } from "react";
import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { isDark, onTheme } from "../ui/theme";

// Fonts come from the app itself (vite.config.ts copies them into the build), never from Excalidraw's CDN fallback.
// Absolute, so it also resolves under the capacitor:// scheme the iOS app runs on.
const assets = import.meta.env.DEV ? "/node_modules/@excalidraw/excalidraw/dist/prod/" : `${import.meta.env.BASE_URL}excalidraw/`;
Object.assign(window, { EXCALIDRAW_ASSET_PATH: new URL(assets, location.href).href });

export default function Board() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => onTheme(() => setDark(isDark())), []);
  return <Excalidraw theme={dark ? "dark" : "light"} UIOptions={{ tools: { image: false } }} aiEnabled={false} />;
}
