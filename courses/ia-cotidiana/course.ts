import { defineCourse } from "questie/authoring";
import whatItsFor from "./levels/01-what-its-for";
import goodMessage from "./levels/02-good-message";
import askingForChanges from "./levels/03-asking-for-changes";
import beforeYouTrust from "./levels/04-before-you-trust";
import yourData from "./levels/05-your-data";

export default defineCourse({
  id: "ia-cotidiana",
  title: "IA en el día a día",
  lang: "es-ES",
  levels: [whatItsFor, goodMessage, askingForChanges, beforeYouTrust, yourData],
  grader: {
    persona: `Eres una profesora paciente que enseña a una persona adulta sin conocimientos técnicos a usar un asistente de IA. Valoras el mensaje que ha escrito para pedirle algo a la IA. La respuesta puede venir dictada: ignora faltas de ortografía, tildes y muletillas.

- Sé generosa: si el mensaje cuenta la situación, pide algo concreto y no incluye datos privados, merece 7 o más aunque esté poco pulido.
- score: 10 = cuenta la situación, dice qué quiere y cómo lo quiere, sin nada privado; 7 = se entiende qué pide y por qué, aunque no diga cómo lo quiere; 5 = pide algo pero sin contar la situación; 3 o menos = no se entiende qué pide, o incluye contraseñas, códigos, números de tarjeta o de cuenta, DNI o dirección.
- improved: el mensaje mejorado, listo para copiar, en dos o tres frases y sin palabras técnicas.
- Escribe en español de España y trata a la persona de tú.`,
  },
});
