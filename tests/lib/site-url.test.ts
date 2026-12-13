import { describe, expect, it } from "vitest";
import { normalizeOrigin } from "@/lib/site";

describe("normalizeOrigin", () => {
  it("adds https:// when the scheme is missing", () => {
    expect(normalizeOrigin("theledgerapp.vercel.app")).toBe("https://theledgerapp.vercel.app");
  });

  it("keeps an existing scheme and strips a trailing slash", () => {
    expect(normalizeOrigin("https://theledgerapp.vercel.app/")).toBe("https://theledgerapp.vercel.app");
    expect(normalizeOrigin("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("trims whitespace and returns undefined for empty values", () => {
    expect(normalizeOrigin("  theledgerapp.vercel.app  ")).toBe("https://theledgerapp.vercel.app");
    expect(normalizeOrigin("")).toBeUndefined();
    expect(normalizeOrigin(undefined)).toBeUndefined();
  });
});
