import type { Level } from "questie/authoring";

// Objectives: tell what is safe to type into an assistant from what is not; strip personal data from a request;
// write a full prompt (context, task, format) without private data.

const level: Level = {
  id: "tus-datos",
  order: 5,
  title: "Tus datos",
  boss: true,
  theory: [
    {
      title: "Lo que escribes no es secreto",
      tip: "Lo que no le contarías a un desconocido, no se lo escribas a la IA.",
      blocks: [
        {
          kind: "md",
          text: `Lo que le escribes se guarda en los servidores de la empresa, y puede que alguien de la empresa lo lea. Nunca le escribas:

- Contraseñas ni códigos que te llegan por SMS
- Números de tarjeta o de cuenta
- Tu DNI, tu dirección o tu teléfono
- Informes médicos con tu nombre
- Datos de otras personas`,
        },
      ],
    },
    {
      title: "Quita lo personal",
      blocks: [
        {
          kind: "md",
          text: `**Antes**

> Soy María López, vivo en la calle Mayor 5 y el banco me cobra 30 € al mes. ¿Cómo reclamo?

**Después**

> El banco me cobra 30 € al mes de comisión. ¿Cómo reclamo?

Sin nombre ni dirección, la respuesta es igual de buena.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "tus-datos-sort",
      type: "sort",
      prompt: "¿Se lo escribirías a la IA?",
      buckets: ["Sí", "No"],
      items: [
        { text: "Cuántos sois a comer el domingo", bucket: 0 },
        { text: "La comisión que te cobra el banco", bucket: 0 },
        { text: "Una receta que quieres adaptar", bucket: 0 },
        { text: "La contraseña de tu correo", bucket: 1 },
        { text: "El código que te llega por SMS", bucket: 1 },
        { text: "El número de tu tarjeta", bucket: 1 },
      ],
      explain: "Contar la situación o pegar una receta no revela quién eres. Contraseñas, códigos y tarjetas dan acceso a tu dinero o tus cuentas: no se escriben nunca.",
    },
    {
      id: "tus-datos-mensaje",
      type: "written",
      prompt: "El banco te ha cobrado una comisión de 30 € que no esperabas. Escribe el mensaje que le mandarías a la IA para que te ayude a reclamar.",
      model: "El banco me ha cobrado una comisión de 30 € que no esperaba. Escríbeme una reclamación corta y educada para enviársela, sin datos personales: mi nombre y mi cuenta los pongo yo después.",
      keyPoints: [
        "Cuenta la situación: una comisión de 30 € que no esperaba",
        "Dice qué quiere: una reclamación o los pasos para reclamar",
        "Dice cómo lo quiere: por ejemplo corta, educada o en pasos",
        "No incluye datos privados: nombre completo, DNI, número de cuenta o de tarjeta",
      ],
    },
  ],
};

export default level;
