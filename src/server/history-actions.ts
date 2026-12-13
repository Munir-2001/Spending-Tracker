"use server";

import { getUserId } from "@/server/workspace";
import { FEED_START, getFeedHistory } from "@/server/price-history";
import * as v from "@/server/validation";

/**
 * Historical daily prices for the asset dashboard chart. Signed-in users only
 * (server functions are public POST endpoints), with a validated, bounded input:
 * an allowlisted code, a supported currency, at most 120 dates — and only days
 * the feed actually publishes (FEED_START → today).
 */
export async function getPriceHistory(raw: {
  code: string;
  currency: string;
  dates: string[];
}): Promise<{ date: string; price: number }[]> {
  await getUserId();
  const input = v.priceHistoryInput.parse(raw);
  const today = new Date().toISOString().slice(0, 10);
  const dates = [...new Set(input.dates)].filter((d) => d >= FEED_START && d <= today).sort();
  if (dates.length === 0) return [];
  return getFeedHistory(input.code, input.currency, dates);
}
