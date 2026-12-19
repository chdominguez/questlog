import { describe, expect, it } from "vitest";
import { checkEpisode, pickLevels, type Episode } from "./episodes";

const ep = (say: string): Episode => ({
  title: "1 · Test", lang: "en-US", speech: "zh-CN", intro: "", itemsIntro: "",
  items: [{ meaning: "music", say, example: "我喜欢听音乐。", exampleMeaning: "I like music." }],
  dialogueIntro: "", dialogue: [{ speaker: "A", say: "你好！", meaning: "Hello." }], dialogueAgain: "",
  quizIntro: "", quiz: [{ ask: "How do you say music?", answer: "音乐" }], outro: "",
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
