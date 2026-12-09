import type { games as en } from "../en/games";

export const games: typeof en = {
  quiz: "Quiz rápido",
  match: "Carrera de parejas",
  order: "Orden rápido",
  falling: "Lluvia de palabras",
  arcade: "Arcade",
  best: (v) => `Mejor ${v}`,
  locked: "Bloqueado",
  go: "Ya",
  newBest: "Nuevo récord",
  playAgain: "Jugar otra vez",
  lives: (n) => (n === 1 ? "1 vida" : `${n} vidas`),
  answer: "Respuesta",
  timesUp: "Se acabó el tiempo",
  enter: "Intro",
};
