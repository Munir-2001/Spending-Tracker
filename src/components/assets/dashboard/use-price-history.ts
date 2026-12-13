"use client";

import { useEffect, useMemo, useState } from "react";

import { getPriceHistory } from "@/server/history-actions";
import {
  addDays,
  feedToUnitPrice,
  sampleDates,
  type HoldingKind,
  type PricePoint,
} from "@/lib/asset-dashboard";

/** Points drawn across the full history; purchase dates are always added on top. */
const CHART_POINTS = 60;
/** Context shown before the first purchase. */
const LEAD_IN_DAYS = 30;

type Status = "loading" | "ready" | "error";

/**
 * Daily market price per dashboard unit from shortly before the first purchase
 * to today. Past days come from the historical feed; today is the app's own live
 * price, so the chart ends exactly where the headline figures are.
 */
export function usePriceHistory({
  kind,
  code,
  currency,
  firstDate,
  lotDates,
  today,
  currentPrice,
}: {
  kind: HoldingKind;
  code: string | null; // "xau" or a coin ticker; null = no market feed
  currency: string;
  firstDate: string | null;
  lotDates: string[];
  today: string;
  currentPrice: number | null;
}): { points: PricePoint[]; status: Status } {
  const dates = useMemo(() => {
    if (!firstDate) return [];
    const sampled = sampleDates(addDays(firstDate, -LEAD_IN_DAYS), today, CHART_POINTS);
    return [...new Set([...sampled, ...lotDates])].filter((d) => d < today).sort();
  }, [firstDate, lotDates, today]);

  const key = `${code}|${currency}|${dates.join(",")}`;
  const [state, setState] = useState<{ key: string; history: PricePoint[]; status: Status }>({
    key: "",
    history: [],
    status: "loading",
  });

  useEffect(() => {
    if (!code || dates.length === 0) return;
    let cancelled = false;
    getPriceHistory({ code, currency, dates })
      .then((rows) => {
        if (cancelled) return;
        const history = rows.map((r) => ({ date: r.date, price: feedToUnitPrice(kind, r.price) }));
        setState({ key, history, status: "ready" });
      })
      .catch(() => {
        if (!cancelled) setState({ key, history: [], status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [key, code, currency, dates, kind]);

  const noFeed = !code || dates.length === 0;
  const status: Status = noFeed ? "ready" : state.key === key ? state.status : "loading";
  const history = state.key === key ? state.history : [];
  const points =
    currentPrice != null && currentPrice > 0
      ? [...history, { date: today, price: currentPrice }]
      : history;
  return { points, status };
}
