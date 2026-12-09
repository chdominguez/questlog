import type { narration as en } from "../en/narration";

export const narration: typeof en = {
  listen: "Escuchar",
  preparing: "Preparando audio",
  audioFailed: "Falló el audio",
  refunded: (n) => `${n} créditos reembolsados`,
  playFailed: "No se pudo reproducir el audio",
  pause: "Pausar",
  play: "Reproducir",
  position: "Posición",
  positionText: (at, total) => `${at} de ${total}`,
  speed: (rate) => `Velocidad ${rate}x`,
};
