import type { Level } from "questie/authoring";

// Objectives: pick which facts in an answer need checking; check them in the official source or with a person,
// not by asking the AI (or another AI) again.

const level: Level = {
  id: "antes-de-fiarte",
  order: 4,
  title: "Antes de fiarte",
  theory: [
    {
      title: "Se equivoca con seguridad",
      blocks: [
        {
          kind: "md",
          text: "A veces la IA se inventa un horario, una cifra o una ley que no existe, y lo cuenta con el mismo tono que lo que es cierto.\n\nTampoco sabe siempre lo que ha pasado esta semana ni lo que pasa en tu barrio.",
        },
      ],
    },
    {
      title: "Cómo comprobar",
      tip: "Cuanto más importa el dato, más hay que comprobarlo.",
      blocks: [
        {
          kind: "md",
          text: `- **Datos**: en la fuente oficial. La web del ayuntamiento, la del banco, el prospecto, la etiqueta del producto.
- **Salud, dinero o papeles**: con una persona que sepa. La farmacia, el médico, el banco, la gestoría.
- Preguntarle a la IA «¿seguro?» no sirve: puede decir que sí aunque esté mal.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "antes-de-fiarte-cuales",
      type: "multi",
      prompt: "La IA te ha preparado la comida del domingo para 6, con uno celíaco. ¿Qué compruebas antes de fiarte?",
      options: [
        "Si un producto lleva gluten",
        "El horario del súper el domingo",
        "La idea de empezar con una crema",
        "El texto para invitar a la familia",
      ],
      answers: [0, 1],
      explain: "El gluten se comprueba en la etiqueta y el horario en la web del súper: si fallan, hay problema. La idea de la crema y el texto de la invitación son cosa de gustos.",
    },
    {
      id: "antes-de-fiarte-medicina",
      type: "quiz",
      prompt: "La IA te dice cuánto jarabe puede tomar un niño de 8 años. ¿Qué haces?",
      options: [
        "Lo confirmas en el prospecto o en la farmacia.",
        "Le preguntas a la IA si está segura y te fías.",
        "Lo preguntas en otra IA y te fías si coincide.",
        "Te fías, porque lo ha dicho con mucha seguridad.",
      ],
      answer: 0,
      explain: "Una dosis se comprueba en el prospecto o con el farmacéutico. La IA puede decir que está segura aunque se equivoque, y otra IA puede cometer el mismo error.",
    },
  ],
};

export default level;
