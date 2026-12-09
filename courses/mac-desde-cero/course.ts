import { defineCourse } from "questie/authoring";
import dock from "./levels/01-el-dock";
import archivos from "./levels/02-tus-archivos";
import atajos from "./levels/03-atajos";
import seguridad from "./levels/04-seguridad";

export default defineCourse({
  id: "mac-desde-cero",
  title: "El Mac desde cero",
  lang: "es-ES",
  levels: [dock, archivos, atajos, seguridad],
});
