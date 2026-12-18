import { describe, expect, it } from "vitest";
import { checkEpisode, pickLevels, type Episode } from "./episodes";

const ep = (say: string): Episode => ({
  title: "1 · Test", lang: "es-ES", speech: "zh-CN", intro: "", itemsIntro: "",
  items: [{ meaning: "música", say, example: "我喜欢听音乐。", exampleMeaning: "Me gusta la música." }],
  dialogueIntro: "", dialogue: [{ speaker: "A", say: "你好！", meaning: "Hola." }], dialogueAgain: "",
  quizIntro: "", quiz: [{ ask: "¿Cómo dices música?", answer: "音乐" }], outro: "",
});

describe("course audio episodes", () => {
  it("flags target text the voice would misread", () => {
    expect(checkEpisode(ep("音乐"))).toEqual([]);
    expect(checkEpisode(ep("yīnyuè"))).toEqual(['bad target text: "yīnyuè"']);
    expect(checkEpisode(ep(" "))).toHaveLength(1);
  });

  it("picks levels by 1-based number", () => {
    expect(pickLevels(undefined, 3)).toEqual([1, 2, 3]);
    expect(pickLevels("1-2,5", 5)).toEqual([1, 2, 5]);
    expect(() => pickLevels("4-9", 5)).toThrow(/Bad --levels/);
  });
});
