import { describe, it, expect } from "vitest";

import { MAX_HISTORY_DATES, priceHistoryInput } from "@/server/validation";

const ok = { code: "XAU", currency: "pkr", dates: ["2026-07-18"] };

describe("priceHistoryInput", () => {
  it("normalises gold and currency codes", () => {
    expect(priceHistoryInput.parse(ok)).toEqual({
      code: "xau",
      currency: "PKR",
      dates: ["2026-07-18"],
    });
  });

  it("accepts a listed coin ticker", () => {
    expect(priceHistoryInput.parse({ ...ok, code: "btc" }).code).toBe("btc");
  });

  it("rejects codes outside the allowlist", () => {
    expect(() => priceHistoryInput.parse({ ...ok, code: "../etc" })).toThrow();
    expect(() => priceHistoryInput.parse({ ...ok, code: "nope" })).toThrow();
  });

  it("rejects unsupported currencies", () => {
    expect(() => priceHistoryInput.parse({ ...ok, currency: "XYZ" })).toThrow();
  });

  it("rejects malformed dates", () => {
    expect(() => priceHistoryInput.parse({ ...ok, dates: ["18/07/2026"] })).toThrow();
  });

  it("caps how many dates one call can request", () => {
    const many = Array.from({ length: MAX_HISTORY_DATES + 1 }, () => "2026-07-18");
    expect(() => priceHistoryInput.parse({ ...ok, dates: many })).toThrow();
    expect(() => priceHistoryInput.parse({ ...ok, dates: [] })).toThrow();
  });
});
