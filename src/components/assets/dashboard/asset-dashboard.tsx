"use client";

import { useMemo } from "react";

import { Reveal } from "@/components/reveal";
import { SectionCard } from "@/components/ui/section-card";
import { StatTile } from "@/components/ui/stat-tile";
import { LotsList } from "@/components/assets/dashboard/lots-list";
import { PriceChart } from "@/components/assets/dashboard/price-chart";
import { ValueChart } from "@/components/assets/dashboard/value-chart";
import { WhatIf } from "@/components/assets/dashboard/what-if";
import { usePriceHistory } from "@/components/assets/dashboard/use-price-history";
import {
  buildSeries,
  holdingSummary,
  lotRows,
  normalizeLots,
  type HoldingKind,
} from "@/lib/asset-dashboard";
import { toMajorUnits, toMinorUnits, type Fx } from "@/lib/currency";
import type { AssetLot } from "@/lib/data";
import { formatMoney } from "@/lib/format";

/**
 * Dashboard for a market-priced holding — one asset, or several combined (all
 * gold). Headline P/L + break-even, price history with your buys marked, value
 * vs. money put in, every purchase, and what-if calculators.
 */
export function AssetDashboard({
  kind,
  code,
  currency,
  lots,
  currentPrice,
  unitLabel,
  netWorth,
  fx,
  assetName,
  onEditLot,
}: {
  kind: HoldingKind;
  code: string | null;
  currency: string;
  lots: AssetLot[];
  currentPrice: number; // major units per unit, today
  unitLabel: string; // "tola", "BTC"
  netWorth: number | null; // base-currency minor units, for "share of net worth"
  fx: Fx;
  assetName?: (assetId: string) => string | undefined;
  onEditLot: (lot: AssetLot) => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const unitDigits = kind === "gold" ? 2 : 8;

  const dash = useMemo(() => normalizeLots(lots, kind, currency, fx), [lots, kind, currency, fx]);
  const summary = useMemo(
    () => holdingSummary(dash, currentPrice, currency, today),
    [dash, currentPrice, currency, today]
  );
  const rows = useMemo(
    () => lotRows(dash, currentPrice, currency, today),
    [dash, currentPrice, currency, today]
  );
  const lotDates = useMemo(() => dash.map((l) => l.date), [dash]);

  const { points, status } = usePriceHistory({
    kind,
    code,
    currency,
    firstDate: summary.firstDate,
    lotDates,
    today,
    currentPrice,
  });
  const series = useMemo(() => buildSeries(dash, points, currency), [dash, points, currency]);

  const money = (minor: number, signed = false) => formatMoney(minor, { currency, signed });
  const perUnit = (major: number) => `${money(toMinorUnits(major, currency))}/${unitLabel}`;
  const share =
    netWorth && netWorth > 0 ? (fx.toBase(summary.value, currency) / netWorth) * 100 : null;
  const feePerUnit = summary.units ? toMajorUnits(summary.fees, currency) / summary.units : 0;
  const tone = summary.pl >= 0 ? "income" : "expense";

  return (
    <div className="space-y-4">
      <Reveal delay={0.04}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatTile accent label="Worth now" value={money(summary.value)} />
          <StatTile label="You paid" value={money(summary.invested)} />
          <StatTile
            label="Gain / loss"
            tone={tone}
            value={
              <>
                {money(summary.pl, true)}
                {summary.plPct != null && (
                  <span className="ml-1.5 text-sm">
                    {summary.pl >= 0 ? "+" : ""}
                    {summary.plPct.toFixed(1)}%
                  </span>
                )}
              </>
            }
          />
          <StatTile label="Break-even" value={perUnit(summary.avgCost)} />
        </div>
      </Reveal>

      <Reveal delay={0.06}>
        <p className="num text-xs text-muted-foreground">
          {summary.units.toLocaleString(undefined, { maximumFractionDigits: unitDigits })}{" "}
          {unitLabel} · today {perUnit(currentPrice)}
          {summary.toBreakEvenPct != null &&
            (summary.toBreakEvenPct > 0
              ? ` · needs +${summary.toBreakEvenPct.toFixed(1)}% to break even`
              : " · above break-even")}
          {summary.daysHeld != null && ` · held ${summary.daysHeld} days`}
          {share != null && ` · ${share.toFixed(0)}% of net worth`}
          {summary.fees > 0 && ` · ${money(summary.fees)} paid in fees`}
        </p>
      </Reveal>

      <Reveal delay={0.08}>
        <SectionCard title="Price vs. your buys" bodyClassName="p-5">
          <PriceChart
            points={points}
            lots={rows}
            avgCost={summary.avgCost}
            currency={currency}
            unitLabel={unitLabel}
            today={today}
            loading={status === "loading"}
          />
          {status === "error" && (
            <p className="mt-2 text-xs text-muted-foreground">
              Couldn&apos;t load past prices right now — showing today only.
            </p>
          )}
        </SectionCard>
      </Reveal>

      {series.length >= 2 && (
        <Reveal delay={0.1}>
          <SectionCard
            title="Worth vs. money put in"
            trailing={
              <span className="text-[11px] text-muted-foreground">dashed = paid in</span>
            }
            bodyClassName="p-5"
          >
            <ValueChart series={series} currency={currency} />
          </SectionCard>
        </Reveal>
      )}

      <Reveal delay={0.12}>
        <SectionCard
          title="Purchases"
          trailing={<span className="text-xs text-muted-foreground">{rows.length}</span>}
        >
          <LotsList
            rows={rows}
            currency={currency}
            unitLabel={unitLabel}
            unitDigits={unitDigits}
            assetName={assetName}
            onEdit={onEditLot}
          />
        </SectionCard>
      </Reveal>

      {summary.units > 0 && (
        <Reveal delay={0.14}>
          <SectionCard title="What if">
            <WhatIf
              summary={summary}
              currentPrice={currentPrice}
              feePerUnit={feePerUnit}
              currency={currency}
              unitLabel={unitLabel}
            />
          </SectionCard>
        </Reveal>
      )}
    </div>
  );
}
