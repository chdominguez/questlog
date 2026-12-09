import type { Level } from "questie/authoring";

// Objectives: tell tasks an assistant does well (writing, summarizing, ideas) from facts to check (prices, hours,
// doses, news); know that a confident tone says nothing about whether an answer is true.

const level: Level = {
  id: "para-que-sirve",
  order: 1,
  title: "Para qué sirve",
  theory: [
    {
      title: "Un asistente que escribe",
      blocks: [
        {
          kind: "md",
          text: "Un asistente de IA (ChatGPT, Gemini, Copilot, Claude…) es un programa al que le escribes como a una persona y te contesta con texto.\n\nHa aprendido de muchísimos textos a escribir respuestas que **suenan bien**. Que suene bien no quiere decir que sea verdad.",
        },
      ],
    },
    {
      title: "Dónde acierta y dónde no",
      tip: "Úsalo para escribir y pensar. Los datos, compruébalos.",
      blocks: [
        {
          kind: "md",
          text: `| Le va bien | Compruébalo |
|---|---|
| Escribir un mensaje o una carta | Precios y horarios |
| Resumir un texto largo | Teléfonos y direcciones |
| Explicar algo con palabras sencillas | Dosis de medicamentos |
| Dar ideas: menús, regalos, planes | Noticias de esta semana |

A veces se inventa un dato y lo dice con total seguridad.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "para-que-sirve-sort",
      type: "sort",
      prompt: "¿Se lo pedirías tal cual o lo comprobarías?",
      buckets: ["Le va bien", "Compruébalo"],
      items: [
        { text: "Escribir una felicitación de cumpleaños", bucket: 0 },
        { text: "Resumir un artículo largo", bucket: 0 },
        { text: "Ideas para la comida del domingo", bucket: 0 },
        { text: "El horario de la farmacia de guardia", bucket: 1 },
        { text: "La dosis de jarabe para un niño", bucket: 1 },
        { text: "El precio de la luz hoy", bucket: 1 },
      ],
      explain: "Escribir, resumir y dar ideas es su fuerte. Horarios, dosis y precios cambian o son delicados: un error ahí cuesta caro, así que se comprueban en la fuente.",
    },
    {
      id: "para-que-sirve-seguro",
      type: "multi",
      style: "truefalse",
      prompt: "Si la IA responde con mucha seguridad, la respuesta es correcta.",
      options: ["Verdadero", "Falso"],
      answers: [1],
      explain: "Falso. Cuando se inventa un dato, lo dice con el mismo tono seguro que cuando acierta. El tono no te dice si es verdad.",
    },
  ],
};

export default level;
