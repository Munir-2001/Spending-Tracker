"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, ComposedChart, Line, ReferenceLine, Scatter, XAxis, YAxis } from "recharts";

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { addDays, type LotRow, type PricePoint } from "@/lib/asset-dashboard";
import { toMinorUnits } from "@/lib/currency";
import { formatCompact, formatMoney } from "@/lib/format";

const chartConfig = {
  price: { label: "Market price", color: "var(--chart-1)" },
  buy: { label: "You paid", color: "var(--foreground)" },
} satisfies ChartConfig;

type Range = "1m" | "3m" | "6m" | "all";
const RANGE_DAYS: Record<Range, number | null> = { "1m": 30, "3m": 91, "6m": 182, all: null };
const RANGES: { value: Range; label: string }[] = [
  { value: "1m", label: "1M" },
  { value: "3m", label: "3M" },
  { value: "6m", label: "6M" },
  { value: "all", label: "All" },
];
/** Vertical breathing room around the plotted values. */
const Y_PADDING = 0.03;

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * Market price per unit over time, a dot at what you paid on each purchase, and
 * a dashed break-even line at your average cost — "when did I buy high?".
 */
export function PriceChart({
  points,
  lots,
  avgCost,
  currency,
  unitLabel,
  today,
  loading,
}: {
  points: PricePoint[];
  lots: LotRow[];
  avgCost: number;
  currency: string;
  unitLabel: string;
  today: string;
  loading: boolean;
}) {
  const [range, setRange] = useState<Range>("all");
  const money = (major: number) => formatMoney(toMinorUnits(major, currency), { currency });

  const data = useMemo(() => {
    const days = RANGE_DAYS[range];
    const cutoff = days == null ? "" : addDays(today, -days);
    // Average price paid per purchase date (several lots can share a day).
    const paid = new Map<string, { cost: number; units: number }>();
    for (const l of lots) {
      const p = paid.get(l.date) ?? { cost: 0, units: 0 };
      paid.set(l.date, { cost: p.cost + l.pricePaid * l.units, units: p.units + l.units });
    }
    return points
      .filter((p) => p.date >= cutoff)
      .map((p) => {
        const buy = paid.get(p.date);
        return { ...p, buy: buy && buy.units ? buy.cost / buy.units : undefined };
      });
  }, [points, lots, range, today]);

  const domain = useMemo(() => {
    const vals = data.flatMap((d) => (d.buy ? [d.price, d.buy] : [d.price]));
    if (avgCost > 0) vals.push(avgCost);
    if (vals.length === 0) return undefined;
    return [Math.min(...vals) * (1 - Y_PADDING), Math.max(...vals) * (1 + Y_PADDING)] as [
      number,
      number,
    ];
  }, [data, avgCost]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-4 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded bg-[var(--chart-1)]" /> Market / {unitLabel}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-foreground" /> Your buys
          </span>
          {avgCost > 0 && (
            <span className="flex items-center gap-1.5">
              <span className="h-0 w-4 border-t border-dashed border-expense" /> Break-even
            </span>
          )}
        </div>
        <Segmented value={range} onChange={setRange} options={RANGES} ariaLabel="Chart range" />
      </div>

      {loading && data.length <= 1 ? (
        <Skeleton className="h-[260px] w-full rounded-xl" />
      ) : data.length < 2 ? (
        <div className="flex h-[260px] items-center justify-center text-sm text-muted-foreground">
          Not enough price history for this range yet.
        </div>
      ) : (
        <ChartContainer config={chartConfig} className="h-[260px] w-full">
          <ComposedChart data={data} margin={{ left: 4, right: 8, top: 8, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
            <XAxis
              dataKey="date"
              tickFormatter={(d) => shortDate(d as string)}
              minTickGap={40}
              tickLine={false}
              axisLine={false}
              tickMargin={10}
              className="text-xs"
            />
            <YAxis
              domain={domain}
              tickLine={false}
              axisLine={false}
              width={56}
              tickFormatter={(v) => formatCompact(toMinorUnits(v as number, currency), currency)}
              className="text-xs"
            />
            {avgCost > 0 && (
              <ReferenceLine
                y={avgCost}
                stroke="var(--expense)"
                strokeDasharray="5 4"
                ifOverflow="extendDomain"
              />
            )}
            <ChartTooltip
              cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
              content={
                <ChartTooltipContent
                  indicator="dot"
                  labelFormatter={(_, payload) => {
                    const iso = payload?.[0]?.payload?.date as string | undefined;
                    return iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "";
                  }}
                  formatter={(value, name) => (
                    <div className="flex w-full items-center justify-between gap-4">
                      <span className="text-muted-foreground">
                        {name === "buy" ? "You paid" : "Market"}
                      </span>
                      <span className="num font-medium">
                        {money(value as number)}/{unitLabel}
                      </span>
                    </div>
                  )}
                />
              }
            />
            <Line
              dataKey="price"
              type="monotone"
              stroke="var(--color-price)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 3.5, strokeWidth: 0 }}
              isAnimationActive={false}
            />
            <Scatter dataKey="buy" fill="var(--color-buy)" isAnimationActive={false} />
          </ComposedChart>
        </ChartContainer>
      )}
    </div>
  );
}
