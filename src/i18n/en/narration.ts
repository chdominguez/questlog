export const narration = {
  listen: "Listen",
  preparing: "Preparing audio",
  audioFailed: "Audio failed",
  refunded: (n: number) => `${n} credits refunded`,
  playFailed: "Couldn't play audio",
  pause: "Pause",
  play: "Play",
  position: "Position",
  positionText: (at: string, total: string) => `${at} of ${total}`,
  speed: (rate: number) => `Speed ${rate}x`,
};
