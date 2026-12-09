import type { ui as en } from "../en/ui";

export const ui: typeof en = {
  failedToLoad: "No se pudo cargar",
  diagram: "Diagrama",
  diagramError: (msg) => `Error en el diagrama: ${msg}`,
  flow: "Flujo",
  tip: "Consejo",
};
