import type { Level } from "questie/authoring";

// Objectives: treat the first answer as a draft and ask for concrete changes in the same conversation.

const level: Level = {
  id: "pedir-cambios",
  order: 3,
  title: "Pedir cambios",
  theory: [
    {
      title: "La primera respuesta es un borrador",
      tip: "Di qué cambiar, no solo que no te gusta.",
      blocks: [
        {
          kind: "md",
          text: `Si la respuesta no te convence, no empieces de cero: contesta en la misma conversación. La IA recuerda lo que habéis hablado.

- «Más corto, de 3 líneas.»
- «Más cercano, sin palabras raras.»
- «Quita el postre, que lo llevo yo.»
- «Dame otras 3 ideas.»`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "pedir-cambios-largo",
      type: "quiz",
      prompt: "La IA te ha escrito una felicitación de jubilación, pero es larguísima y muy formal. ¿Qué haces?",
      options: [
        "Le contestas: «Hazla más corta y cercana, de 3 líneas».",
        "Le contestas: «No me gusta nada, hazla otra vez».",
        "Abres una conversación nueva y le pides lo mismo.",
        "La envías así, porque la IA sabe cómo se escribe.",
      ],
      answer: 0,
      explain: "Decir qué cambiar (más corta, más cercana) le da una pista clara. «No me gusta» no dice qué arreglar, y empezar de cero pierde lo que ya le habías contado.",
    },
    {
      id: "pedir-cambios-orden",
      type: "order",
      prompt: "Ordena esta conversación con la IA.",
      steps: [
        "Tú: «Somos 6 a comer el domingo y uno es celíaco. Propón un menú en una lista.»",
        "IA: crema de calabaza, pollo asado y flan.",
        "Tú: «Quita el postre, que lo llevo yo.»",
        "IA: el menú sin postre y la lista de la compra.",
      ],
      explain: "Primero el mensaje con contexto, tarea y formato. Después, en la misma conversación, pides el cambio y la IA corrige su respuesta.",
    },
  ],
};

export default level;
