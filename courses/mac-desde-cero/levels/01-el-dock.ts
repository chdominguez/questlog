import type { Level } from "questie/authoring";

// Objectives: open an app from the Dock with one click; name the everyday apps; tell closing a window (red button)
// from quitting the app (Cmd+Q).

const level: Level = {
  id: "el-dock",
  order: 1,
  title: "El Dock",
  theory: [
    {
      title: "La fila de abajo",
      tip: "Basta un clic, sin doble clic.",
      blocks: [
        {
          kind: "md",
          text: `El **Dock** es la fila de iconos de la parte de abajo de la pantalla. Cada icono es una app: haz clic en uno para abrirla.

| App | Para qué |
|---|---|
| Finder | Ver tus archivos y carpetas |
| Safari | Navegar por internet |
| Mail | Leer y escribir correos |
| Fotos | Ver tus fotos |
| Ajustes del Sistema | Cambiar la configuración del Mac |`,
        },
      ],
    },
    {
      title: "Cerrar no es salir",
      blocks: [
        {
          kind: "md",
          text: "El botón rojo de arriba a la izquierda cierra la ventana, pero casi siempre la app sigue abierta: lo ves en el puntito que queda debajo de su icono en el Dock.\n\nPara salir del todo, pulsa **⌘ Cmd + Q**.",
        },
      ],
    },
  ],
  challenges: [
    {
      id: "el-dock-apps",
      type: "match",
      prompt: "Une cada app con lo que hace.",
      pairs: [
        { left: "Finder", right: "Tus archivos y carpetas" },
        { left: "Safari", right: "Internet" },
        { left: "Mail", right: "El correo" },
        { left: "Ajustes del Sistema", right: "La configuración del Mac" },
      ],
      explain: "Finder guarda tus archivos, Safari abre páginas web, Mail lleva el correo y en Ajustes del Sistema se cambia la configuración.",
    },
    {
      id: "el-dock-boton-rojo",
      type: "quiz",
      prompt: "Has cerrado Safari con el botón rojo, pero debajo de su icono en el Dock sigue el puntito. ¿Qué pasa?",
      options: [
        "Safari sigue abierto. Se sale con ⌘ Cmd + Q.",
        "Safari se ha cerrado del todo.",
        "Safari se ha borrado del Mac.",
        "El Mac se ha quedado colgado.",
      ],
      answer: 0,
      explain: "El botón rojo cierra la ventana, no la app. El puntito dice que sigue abierta; con ⌘ Cmd + Q sales del todo.",
    },
  ],
};

export default level;
