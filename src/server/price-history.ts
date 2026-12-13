import "server-only";

import { CURRENCIES } from "@/lib/currency";
import { createAdminClient } from "@/lib/supabase/admin";
import { dbCacheGetMany, dbCacheSetMany, sane, timedFetch } from "@/server/prices";

/**
 * Daily historical prices for gold (xau, per troy ounce) and crypto (per coin),
 * from Fawaz Ahmed's free currency-api — dated snapshots on a CDN, no API key.
 * jsDelivr is primary; the Cloudflare Pages mirror is the fallback.
 *
 * A past day's price never changes, so each (code, date) is cached in the shared
 * `price_cache` table forever and fetched from upstream at most once for the
 * whole app. Local mode (no service role) caches in memory for the process.
 */

/** First date the feed publishes snapshots for. */
export const FEED_START = "2024-03-02";
const MAX_FEED_PRICE = 1e12; // generous sanity bound across all currencies
const CONCURRENCY = 6;

type DayPrices = Record<string, number>; // currency code → price (major units)

const feedUrls = (code: string, date: string) => [
  `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${code}.json`,
  `https://${date}.currency-api.pages.dev/v1/currencies/${code}.json`,
];

const memoryCache = new Map<string, DayPrices>();
const cacheKey = (code: string, date: string) => `hist:${code}:${date}`;

/** One day's prices for `code` in every supported currency, or null on failure. */
async function fetchDay(code: string, date: string): Promise<DayPrices | null> {
  for (const url of feedUrls(code, date)) {
    try {
      const res = await timedFetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const body: unknown = await res.json();
      const map = (body as Record<string, unknown> | null)?.[code];
      if (!map || typeof map !== "object") continue;
      const out: DayPrices = {};
      for (const { code: ccy } of CURRENCIES) {
        const v = sane((map as Record<string, unknown>)[ccy.toLowerCase()], MAX_FEED_PRICE);
        if (v != null) out[ccy] = v;
      }
      if (Object.keys(out).length > 0) return out;
    } catch {
      /* try the mirror */
    }
  }
  return null;
}

/** Run `fn` over `items` with at most `limit` in flight. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Prices of `code` in `currency` on each of `dates` (major units per feed unit).
 * Days the feed can't supply are left out rather than guessed.
 */
export async function getFeedHistory(
  code: string,
  currency: string,
  dates: string[]
): Promise<{ date: string; price: number }[]> {
  const admin = createAdminClient();
  const known = new Map<string, DayPrices>();

  if (admin) {
    const hits = await dbCacheGetMany(admin, dates.map((d) => cacheKey(code, d)));
    for (const d of dates) {
      const hit = hits.get(cacheKey(code, d));
      if (hit) known.set(d, hit.data as DayPrices);
    }
  } else {
    for (const d of dates) {
      const hit = memoryCache.get(cacheKey(code, d));
      if (hit) known.set(d, hit);
    }
  }

  const missing = dates.filter((d) => !known.has(d));
  const fetched = await pool(missing, CONCURRENCY, (d) => fetchDay(code, d));
  const fresh: { key: string; data: DayPrices }[] = [];
  missing.forEach((d, i) => {
    const day = fetched[i];
    if (!day) return;
    known.set(d, day);
    fresh.push({ key: cacheKey(code, d), data: day });
  });

  if (admin) await dbCacheSetMany(admin, fresh);
  else for (const f of fresh) memoryCache.set(f.key, f.data);

  return dates
    .map((date) => ({ date, price: known.get(date)?.[currency] }))
    .filter((p): p is { date: string; price: number } => typeof p.price === "number");
}
