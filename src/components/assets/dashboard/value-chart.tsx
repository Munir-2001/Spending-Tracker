"use client";

import { Area, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import type { SeriesPoint } from "@/lib/asset-dashboard";
import { formatCompact, formatMoney } from "@/lib/format";

const chartConfig = {
  value: { label: "Worth", color: "var(--chart-1)" },
  invested: { label: "Put in", color: "var(--chart-4)" },
} satisfies ChartConfig;

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * What the holding was worth each day vs. the money put in so far (a step line
 * that jumps on each purchase). The gap between them is the running P/L.
 */
export function ValueChart({ series, currency }: { series: SeriesPoint[]; currency: string }) {
  if (series.length < 2) return null;
  return (
    <ChartContainer config={chartConfig} className="h-[220px] w-full">
      <ComposedChart data={series} margin={{ left: 4, right: 8, top: 8, bottom: 0 }}>
        <defs>
          <linearGradient id="fillAssetValue" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-value)" stopOpacity={0.25} />
            <stop offset="100%" stopColor="var(--color-value)" stopOpacity={0} />
          </linearGradient>
        </defs>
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
          tickLine={false}
          axisLine={false}
          width={56}
          tickFormatter={(v) => formatCompact(v as number, currency)}
          className="text-xs"
        />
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
                    {name === "invested" ? "Put in" : "Worth"}
                  </span>
                  <span className="num font-medium">
                    {formatMoney(value as number, { currency })}
                  </span>
                </div>
              )}
            />
          }
        />
        <Area
          dataKey="value"
          type="monotone"
          stroke="var(--color-value)"
          strokeWidth={2}
          fill="url(#fillAssetValue)"
          dot={false}
          isAnimationActive={false}
        />
        <Line
          dataKey="invested"
          type="stepAfter"
          stroke="var(--color-invested)"
          strokeWidth={1.5}
          strokeDasharray="4 3"
          dot={false}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ChartContainer>
  );
}
