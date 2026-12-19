import type { Level } from "questie/authoring";

// Objectives: name the four parts of a clear prompt (context, task, format, example) and pick the prompt that has them.

const level: Level = {
  id: "buen-mensaje",
  order: 2,
  title: "Un buen mensaje",
  theory: [
    {
      title: "Las cuatro piezas",
      blocks: [
        {
          kind: "md",
          text: `Lo que le escribes a la IA se llama *prompt*. Uno bueno tiene cuatro piezas:

- **Contexto**: qué pasa. «Somos 6 a comer el domingo y uno es celíaco.»
- **Tarea**: qué quieres. «Propón un menú.»
- **Formato**: cómo lo quieres. «En una lista corta, con la compra al final.»
- **Ejemplo**, si lo tienes: «Algo como el cocido de mi madre, pero más ligero.»`,
        },
      ],
    },
    {
      title: "Antes y después",
      tip: "Escríbele como a alguien listo que no te conoce de nada.",
      blocks: [
        {
          kind: "md",
          text: `**Antes**

> Menú para el domingo.

**Después**

> Somos 6 a comer el domingo y uno es celíaco. Propón un menú sencillo sin gluten: primero, segundo y postre. Ponlo en una lista y añade la lista de la compra.

Con el primero, la IA tiene que adivinar. Con el segundo, tiene todo lo que necesita.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "buen-mensaje-piezas",
      type: "match",
      prompt: "Une cada pieza con su frase.",
      pairs: [
        { left: "Contexto", right: "«Somos 6 y uno es celíaco.»" },
        { left: "Tarea", right: "«Propón un menú para el domingo.»" },
        { left: "Formato", right: "«En una lista, con la compra al final.»" },
        { left: "Ejemplo", right: "«Algo como el cocido de mi madre.»" },
      ],
      explain: "El contexto cuenta qué pasa, la tarea dice qué quieres, el formato dice cómo lo quieres y el ejemplo enseña algo parecido.",
    },
    {
      id: "buen-mensaje-mejor",
      type: "quiz",
      prompt: "Quieres felicitar a tu amiga Carmen, que se jubila. ¿Qué le escribes a la IA?",
      options: [
        "«Carmen se jubila después de 40 años de maestra. Escríbele una felicitación cariñosa de 3 líneas para WhatsApp.»",
        "«Escríbeme una felicitación de jubilación que sea muy bonita, muy original, cariñosa y que emocione mucho.»",
        "«Hola, ¿me ayudas? Tengo una amiga que se jubila y no sé qué decirle, a ver qué se te ocurre, gracias.»",
      ],
      answer: 0,
      explain: "Solo el primero cuenta quién es Carmen (contexto), qué escribir (tarea) y cómo (3 líneas para WhatsApp: formato). Pedir que sea «muy bonita» no le da a la IA nada con lo que trabajar.",
    },
  ],
};

export default level;
