import { describe, it, expect } from "vitest";

import { makeFx } from "@/lib/currency";
import type { AssetLot } from "@/lib/data";
import {
  LUNAR_YEAR_DAYS,
  TOLA_GRAMS,
  addDays,
  buildSeries,
  feedToUnitPrice,
  holdingSummary,
  lotRows,
  normalizeLots,
  sampleDates,
  unitsOf,
  whatIfBuy,
  whatIfPrice,
} from "@/lib/asset-dashboard";

const fx = makeFx("EUR", { USD: 1, EUR: 1.08, PKR: 0.0036 });
const TODAY = "2026-11-25";

const lot = (over: Partial<AssetLot>): AssetLot => ({
  id: "l1",
  assetId: "a1",
  date: "2026-07-18",
  quantity: 1,
  unit: "tola",
  karat: 24,
  goldCost: 433000,
  commission: 4000,
  tax: 0,
  costBasis: 437000,
  currency: "PKR",
  purchaseFxRate: null,
  note: null,
  fundingTxnId: null,
  ...over,
});

// Two of your real purchases: 1 tola @ ₨437,000 and 1 tola @ ₨394,000.
const lots = normalizeLots(
  [
    lot({ id: "nov", date: "2026-11-20", costBasis: 394000, goldCost: 390500, commission: 3500 }),
    lot({ id: "jul" }),
  ],
  "gold",
  "PKR",
  fx
);

describe("unitsOf", () => {
  it("counts a 24k tola as one unit", () => {
    expect(unitsOf(lot({}), "gold")).toBeCloseTo(1, 9);
  });

  it("scales 22k gold down to its pure-gold tola", () => {
    expect(unitsOf(lot({ karat: 22 }), "gold")).toBeCloseTo(22 / 24, 9);
  });

  it("converts grams into tola", () => {
    expect(unitsOf(lot({ unit: "gram", quantity: TOLA_GRAMS }), "gold")).toBeCloseTo(1, 9);
  });

  it("uses the raw quantity for crypto", () => {
    expect(unitsOf(lot({ unit: null, quantity: 0.25 }), "crypto")).toBe(0.25);
  });
});

describe("normalizeLots", () => {
  it("sorts oldest first", () => {
    expect(lots.map((l) => l.id)).toEqual(["jul", "nov"]);
  });

  it("converts costs into the display currency", () => {
    const [eur] = normalizeLots([lot({ currency: "EUR", costBasis: 100000 })], "gold", "PKR", fx);
    // €1,000 at 300 PKR/EUR.
    expect(eur.cost).toBe(300000);
  });
});

describe("holdingSummary", () => {
  const s = holdingSummary(lots, 385436, "PKR", TODAY);

  it("totals units and money paid", () => {
    expect(s.units).toBeCloseTo(2, 9);
    expect(s.invested).toBe(831000);
    expect(s.fees).toBe(7500);
  });

  it("values the holding at the current price", () => {
    expect(s.value).toBe(770872);
    expect(s.pl).toBe(-60128);
    expect(s.plPct).toBeCloseTo(-7.2356, 3);
  });

  it("gives the average cost as the break-even price", () => {
    expect(s.avgCost).toBe(415500);
    expect(s.toBreakEvenPct).toBeCloseTo(7.8, 1);
  });

  it("counts days from the first purchase", () => {
    expect(s.firstDate).toBe("2026-07-18");
    expect(s.daysHeld).toBe(130);
  });

  it("handles a holding with no purchases", () => {
    const empty = holdingSummary([], 385436, "PKR", TODAY);
    expect(empty.plPct).toBeNull();
    expect(empty.toBreakEvenPct).toBeNull();
    expect(empty.daysHeld).toBeNull();
  });
});

describe("feedToUnitPrice", () => {
  it("turns a per-ounce gold price into per tola", () => {
    expect(feedToUnitPrice("gold", 1114816)).toBeCloseTo(418056, 0);
  });

  it("leaves crypto prices per coin", () => {
    expect(feedToUnitPrice("crypto", 58654.7)).toBe(58654.7);
  });
});

describe("sampleDates", () => {
  it("includes both ends and stays within the point budget", () => {
    const d = sampleDates("2026-07-18", TODAY, 40);
    expect(d[0]).toBe("2026-07-18");
    expect(d.at(-1)).toBe(TODAY);
    expect(d.length).toBeLessThanOrEqual(40);
  });

  it("returns every day for a short span", () => {
    expect(sampleDates("2026-11-20", TODAY, 40)).toHaveLength(6);
  });

  it("returns just the end date for a zero span", () => {
    expect(sampleDates(TODAY, TODAY, 40)).toEqual([TODAY]);
  });
});

describe("buildSeries", () => {
  it("only counts lots bought on or before each date", () => {
    const series = buildSeries(
      lots,
      [
        { date: "2026-07-01", price: 420000 },
        { date: "2026-08-01", price: 420000 },
        { date: TODAY, price: 385436 },
      ],
      "PKR"
    );
    expect(series[0]).toMatchObject({ value: 0, invested: 0 });
    expect(series[1]).toMatchObject({ value: 420000, invested: 437000 });
    expect(series[2]).toMatchObject({ value: 770872, invested: 831000 });
  });
});

describe("lotRows", () => {
  const rows = lotRows(lots, 385436, "PKR", TODAY);

  it("lists newest first with per-lot P/L", () => {
    expect(rows[0].id).toBe("nov");
    expect(rows[0].pl).toBe(-8564);
    expect(rows[1].pricePaid).toBe(437000);
  });

  it("dates zakat one lunar year after purchase", () => {
    expect(rows[1].hawlDate).toBe(addDays("2026-07-18", LUNAR_YEAR_DAYS));
    expect(rows[1].hawlReached).toBe(false);
  });
});

describe("what-if", () => {
  const s = holdingSummary(lots, 385436, "PKR", TODAY);

  it("revalues the holding at a hypothetical price", () => {
    expect(whatIfPrice(s, 415500, "PKR")).toMatchObject({ value: 831000, pl: 0, plPct: 0 });
  });

  it("lowers the average cost when buying below it", () => {
    const next = whatIfBuy(s, 1, 385436, 4000, "PKR");
    expect(next.units).toBeCloseTo(3, 9);
    expect(next.invested).toBe(1220436);
    expect(next.avgCost).toBeCloseTo(406812, 0);
  });
});
