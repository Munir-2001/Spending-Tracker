/**
 * Maths for the per-asset dashboard (gold + crypto). Everything is expressed in
 * one display currency and one "unit": a tola of 24k-equivalent gold, or one
 * coin. Lots in other units/karats/currencies are normalised into that, so a
 * mixed set of holdings ("all my gold") can be summarised and charted together.
 *
 * Money stays integer minor units; per-unit prices are major units (they're
 * rates, not amounts). Pure + framework-free so it's unit-testable.
 */
import { GRAMS_PER_UNIT, gramsOf, purityOf } from "@/lib/gold";
import { toMajorUnits, toMinorUnits, type Fx } from "@/lib/currency";
import type { AssetLot } from "@/lib/data";

export type HoldingKind = "gold" | "crypto";

/** One Islamic (lunar) year — when zakat falls due on a holding. */
export const LUNAR_YEAR_DAYS = 354;
export const TOLA_GRAMS = GRAMS_PER_UNIT.tola;
const OZT_GRAMS = GRAMS_PER_UNIT.ozt;
const DAY_MS = 86_400_000;

/** A purchase normalised to dashboard units + display currency. */
export type DashLot = {
  id: string;
  assetId: string;
  date: string;
  units: number; // tola of 24k-equivalent gold, or coins
  cost: number; // total paid incl. fees, minor units of the display currency
  fees: number; // commission + tax, minor units of the display currency
  note: string | null;
  source: AssetLot;
};

export type PricePoint = { date: string; price: number }; // major units per unit

const days = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

export function addDays(iso: string, n: number): string {
  return new Date(Date.parse(iso) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Dashboard units in a lot: pure-gold tola for gold, raw quantity for crypto. */
export function unitsOf(lot: AssetLot, kind: HoldingKind): number {
  if (kind === "crypto") return lot.quantity;
  return (gramsOf(lot.quantity, lot.unit ?? "tola") * purityOf(lot.karat)) / TOLA_GRAMS;
}

/** Normalise lots into dashboard units + `currency`, oldest first. */
export function normalizeLots(
  lots: AssetLot[],
  kind: HoldingKind,
  currency: string,
  fx: Fx
): DashLot[] {
  const conv = (minor: number, from: string) =>
    from === currency ? minor : fx.convert(minor, from, currency);
  return lots
    .map((l) => ({
      id: l.id,
      assetId: l.assetId,
      date: l.date,
      units: unitsOf(l, kind),
      cost: conv(l.costBasis, l.currency),
      fees: conv(l.commission + l.tax, l.currency),
      note: l.note,
      source: l,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Historical feed price (per troy ounce for gold, per coin) → per dashboard unit. */
export function feedToUnitPrice(kind: HoldingKind, feedPrice: number): number {
  return kind === "gold" ? (feedPrice / OZT_GRAMS) * TOLA_GRAMS : feedPrice;
}

/** Value (minor units) of `units` at a per-unit `price` (major units). */
const valueAt = (units: number, price: number, currency: string) =>
  toMinorUnits(units * price, currency);

export type HoldingSummary = {
  units: number;
  invested: number; // minor units
  value: number; // minor units
  pl: number; // minor units
  plPct: number | null;
  avgCost: number; // major units per unit, incl. fees — also the break-even price
  toBreakEvenPct: number | null; // % the price must move to break even
  fees: number; // minor units
  firstDate: string | null;
  daysHeld: number | null;
};

/** Headline figures for a holding at the current per-unit `price`. */
export function holdingSummary(
  lots: DashLot[],
  price: number,
  currency: string,
  today: string
): HoldingSummary {
  const units = lots.reduce((s, l) => s + l.units, 0);
  const invested = lots.reduce((s, l) => s + l.cost, 0);
  const fees = lots.reduce((s, l) => s + l.fees, 0);
  const value = valueAt(units, price, currency);
  const pl = value - invested;
  const avgCost = units ? toMajorUnits(invested, currency) / units : 0;
  const firstDate = lots[0]?.date ?? null;
  return {
    units,
    invested,
    value,
    pl,
    plPct: invested ? (pl / invested) * 100 : null,
    avgCost,
    toBreakEvenPct: price > 0 && avgCost > 0 ? (avgCost / price - 1) * 100 : null,
    fees,
    firstDate,
    daysHeld: firstDate ? Math.max(0, days(firstDate, today)) : null,
  };
}

/**
 * Up to `maxPoints` ISO dates from `from` to `to` inclusive, evenly stepped by
 * whole days — enough to draw a smooth line without fetching every single day.
 */
export function sampleDates(from: string, to: string, maxPoints: number): string[] {
  const span = days(from, to);
  if (span <= 0) return [to];
  const step = Math.max(1, Math.ceil(span / Math.max(1, maxPoints - 1)));
  const out: string[] = [];
  for (let d = 0; d < span; d += step) out.push(addDays(from, d));
  out.push(to);
  return out;
}

export type SeriesPoint = {
  date: string;
  price: number; // major units per unit
  value: number; // what the holding was worth that day, minor units
  invested: number; // total paid in by that day, minor units
};

/**
 * Daily value vs. money put in: on each price date, only the lots bought on or
 * before it count. `prices` must be sorted by date.
 */
export function buildSeries(
  lots: DashLot[],
  prices: PricePoint[],
  currency: string
): SeriesPoint[] {
  return prices.map(({ date, price }) => {
    const held = lots.filter((l) => l.date <= date);
    const units = held.reduce((s, l) => s + l.units, 0);
    return {
      date,
      price,
      value: valueAt(units, price, currency),
      invested: held.reduce((s, l) => s + l.cost, 0),
    };
  });
}

export type LotRow = DashLot & {
  pricePaid: number; // major units per unit, incl. fees
  value: number; // minor units now
  pl: number;
  plPct: number | null;
  daysHeld: number;
  hawlDate: string; // when one lunar year has passed
  hawlReached: boolean;
};

/** Per-purchase rows for the table, newest first. */
export function lotRows(
  lots: DashLot[],
  price: number,
  currency: string,
  today: string
): LotRow[] {
  return lots
    .map((l) => {
      const value = valueAt(l.units, price, currency);
      const hawlDate = addDays(l.date, LUNAR_YEAR_DAYS);
      return {
        ...l,
        pricePaid: l.units ? toMajorUnits(l.cost, currency) / l.units : 0,
        value,
        pl: value - l.cost,
        plPct: l.cost ? ((value - l.cost) / l.cost) * 100 : null,
        daysHeld: Math.max(0, days(l.date, today)),
        hawlDate,
        hawlReached: hawlDate <= today,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** What the holding would be worth (and P/L) if the price were `price`. */
export function whatIfPrice(
  summary: Pick<HoldingSummary, "units" | "invested">,
  price: number,
  currency: string
): { value: number; pl: number; plPct: number | null } {
  const value = valueAt(summary.units, price, currency);
  const pl = value - summary.invested;
  return { value, pl, plPct: summary.invested ? (pl / summary.invested) * 100 : null };
}

/** New average cost (= break-even) after buying `units` more at `price` + `fee`. */
export function whatIfBuy(
  summary: Pick<HoldingSummary, "units" | "invested">,
  units: number,
  price: number,
  fee: number, // minor units
  currency: string
): { units: number; invested: number; avgCost: number } {
  const totalUnits = summary.units + units;
  const invested = summary.invested + valueAt(units, price, currency) + fee;
  return {
    units: totalUnits,
    invested,
    avgCost: totalUnits ? toMajorUnits(invested, currency) / totalUnits : 0,
  };
}

/**
 * Per-gram 24k gold price in `currency` (major units), from the live USD spot
 * and the user's own FX rates — the same price that values gold everywhere else.
 */
export function goldGramPriceIn(currency: string, usdGram: number | null, fx: Fx): number | null {
  if (usdGram == null) return null;
  return (usdGram * (fx.rates.USD ?? 1)) / (fx.rates[currency] ?? 1);
}
