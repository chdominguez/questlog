import { describe, expect, it } from "vitest";
import { pick } from "./index";

describe("pick", () => {
  it("follows the device language", () => {
    expect(pick(null, "es-MX")).toBe("es");
    expect(pick(null, "ES")).toBe("es");
    expect(pick(null, "fr-FR")).toBe("en");
    expect(pick(null, undefined)).toBe("en");
  });
  it("prefers the saved choice", () => {
    expect(pick("en", "es-ES")).toBe("en");
    expect(pick("es", "en-US")).toBe("es");
  });
  it("ignores unknown saved values", () => {
    expect(pick("constructor", "es")).toBe("es");
    expect(pick("fr", "en")).toBe("en");
  });
});
