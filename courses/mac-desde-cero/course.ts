import { defineCourse } from "questie/authoring";
import dock from "./levels/01-the-dock";
import files from "./levels/02-your-files";
import shortcuts from "./levels/03-shortcuts";
import security from "./levels/04-security";

export default defineCourse({
  id: "mac-desde-cero",
  title: "El Mac desde cero",
  lang: "es-ES",
  levels: [dock, files, shortcuts, security],
});
