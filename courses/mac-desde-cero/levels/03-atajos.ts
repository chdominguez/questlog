import type { Level } from "questie/authoring";

// Objectives: use Cmd+C, Cmd+V and Cmd+Z; switch apps with Cmd+Tab; open anything with Cmd+Space; take a screenshot of
// part of the screen with Cmd+Shift+4 and find it on the Escritorio.

const level: Level = {
  id: "atajos",
  order: 3,
  title: "Atajos de teclado",
  theory: [
    {
      title: "La tecla ⌘ Cmd",
      tip: "Con ⌘ + espacio abres cualquier app escribiendo su nombre.",
      blocks: [
        {
          kind: "md",
          text: `La tecla **⌘ Cmd** está a los dos lados de la barra espaciadora. Mantenla pulsada y, sin soltarla, pulsa la otra tecla.

| Atajo | Qué hace |
|---|---|
| ⌘ + C | Copiar lo que has seleccionado |
| ⌘ + V | Pegar |
| ⌘ + Z | Deshacer lo último |
| ⌘ + Tab | Cambiar de app |
| ⌘ + espacio | Buscar en el Mac |`,
        },
      ],
    },
    {
      title: "Capturas de pantalla",
      blocks: [
        {
          kind: "md",
          text: "Pulsa a la vez **⌘ + ⇧ Mayúsculas + 4**. El puntero se convierte en una cruz: arrástrala sobre lo que quieres guardar y suelta.\n\nLa captura aparece en el **Escritorio**. Con **⌘ + ⇧ + 3** sale la pantalla entera.",
        },
      ],
    },
  ],
  challenges: [
    {
      id: "atajos-copiar",
      type: "cloze",
      prompt: "Completa los atajos.",
      text: "Para copiar, ⌘ + {{1}}. Para pegar, ⌘ + {{2}}. Para deshacer, ⌘ + {{3}}.",
      blanks: [{ answers: ["C"] }, { answers: ["V"] }, { answers: ["Z"] }],
      bank: ["C", "V", "Z", "Tab"],
      explain: "C de copiar, V justo al lado para pegar y Z para deshacer. ⌘ + Tab cambia de app.",
    },
    {
      id: "atajos-captura",
      type: "order",
      prompt: "Ordena los pasos para hacer una captura de un trozo de pantalla.",
      steps: [
        "Pulsa a la vez ⌘ + ⇧ + 4.",
        "Arrastra la cruz sobre lo que quieres guardar.",
        "Suelta el botón.",
        "Abre la captura en el Escritorio.",
      ],
      explain: "⌘ + ⇧ + 4 te da la cruz, arrastras, sueltas y la captura queda en el Escritorio.",
    },
  ],
};

export default level;
