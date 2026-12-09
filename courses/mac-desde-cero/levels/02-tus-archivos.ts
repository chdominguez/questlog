import type { Level } from "questie/authoring";

// Objectives: find files in the Finder's main folders (Descargas, Documentos, Escritorio); know the Papelera keeps
// files until it is emptied.

const level: Level = {
  id: "tus-archivos",
  order: 2,
  title: "Tus archivos",
  theory: [
    {
      title: "El Finder",
      blocks: [
        {
          kind: "md",
          text: `El **Finder** es la carita azul, el primer icono del Dock. Ahí están tus archivos, ordenados en carpetas que ves en la columna de la izquierda:

- **Descargas**: lo que bajas de internet o del correo.
- **Documentos**: tus cartas y papeles.
- **Escritorio**: los archivos que ves sobre el fondo de pantalla.`,
        },
      ],
    },
    {
      title: "La Papelera",
      tip: "¿Lo has tirado sin querer? ⌘ Cmd + Z lo devuelve a su sitio.",
      blocks: [
        {
          kind: "md",
          text: "Para borrar un archivo, arrástralo a la **Papelera**, al final del Dock.\n\nAhí todavía no se ha borrado: si te equivocas, abre la Papelera y arrástralo fuera. Solo desaparece cuando eliges **Vaciar Papelera**.",
        },
      ],
    },
  ],
  challenges: [
    {
      id: "tus-archivos-descarga",
      type: "quiz",
      prompt: "Te han mandado una foto por correo y la has descargado. ¿Dónde la buscas?",
      options: [
        "En la carpeta Descargas",
        "En la carpeta Documentos",
        "En la Papelera",
        "En Ajustes del Sistema",
      ],
      answer: 0,
      explain: "Lo que bajas de internet o del correo va a Descargas. Desde ahí puedes moverla a otra carpeta.",
    },
    {
      id: "tus-archivos-papelera",
      type: "multi",
      style: "truefalse",
      prompt: "Si arrastras un archivo a la Papelera, se borra para siempre.",
      options: ["Verdadero", "Falso"],
      answers: [1],
      explain: "Falso. Se queda en la Papelera hasta que la vacías, y mientras tanto puedes sacarlo.",
    },
  ],
};

export default level;
