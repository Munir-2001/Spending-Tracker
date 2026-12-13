"use client";

import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { whatIfBuy, whatIfPrice, type HoldingSummary } from "@/lib/asset-dashboard";
import { currencyInfo, toMinorUnits } from "@/lib/currency";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

const parse = (v: string) => {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const fmtNum = (n: number) => String(Math.round(n));

/**
 * Two scenario calculators: "if the price goes to X" and "if I buy N more at X"
 * (new average cost = new break-even). Nothing is saved.
 */
export function WhatIf({
  summary,
  currentPrice,
  feePerUnit,
  currency,
  unitLabel,
}: {
  summary: HoldingSummary;
  currentPrice: number;
  feePerUnit: number; // major units, typical commission per unit
  currency: string;
  unitLabel: string;
}) {
  const sym = currencyInfo(currency).symbol;
  const money = (minor: number, signed = false) => formatMoney(minor, { currency, signed });
  const moneyMajor = (major: number) => money(toMinorUnits(major, currency));

  const [target, setTarget] = useState(() => fmtNum(currentPrice));
  const [buyUnits, setBuyUnits] = useState("1");
  const [buyPrice, setBuyPrice] = useState(() => fmtNum(currentPrice));

  const targetPrice = parse(target);
  const ifPrice = targetPrice != null ? whatIfPrice(summary, targetPrice, currency) : null;
  const move = targetPrice != null && currentPrice > 0 ? (targetPrice / currentPrice - 1) * 100 : null;

  const units = parse(buyUnits);
  const price = parse(buyPrice);
  const ifBuy =
    units != null && units > 0 && price != null
      ? whatIfBuy(summary, units, price, toMinorUnits(feePerUnit * units, currency), currency)
      : null;
  const breakEvenMove =
    ifBuy && currentPrice > 0 ? (ifBuy.avgCost / currentPrice - 1) * 100 : null;

  return (
    <div className="grid gap-4 p-5 md:grid-cols-2">
      <div className="space-y-3">
        <p className="text-sm font-medium">If the price goes to…</p>
        <div className="space-y-1.5">
          <Label htmlFor="whatif-price" className="text-xs text-muted-foreground">
            Price per {unitLabel} ({sym})
          </Label>
          <Input
            id="whatif-price"
            inputMode="decimal"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="num"
          />
        </div>
        {ifPrice && (
          <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2.5 text-sm">
            <p className="num">
              Worth <span className="font-medium">{money(ifPrice.value)}</span>
              {move != null && (
                <span className="text-muted-foreground">
                  {" "}
                  ({move >= 0 ? "+" : ""}
                  {move.toFixed(1)}% from today)
                </span>
              )}
            </p>
            <p
              className={cn(
                "num mt-0.5 font-medium",
                ifPrice.pl >= 0 ? "text-income" : "text-expense"
              )}
            >
              {money(ifPrice.pl, true)}
              {ifPrice.plPct != null &&
                ` · ${ifPrice.pl >= 0 ? "+" : ""}${ifPrice.plPct.toFixed(1)}%`}
            </p>
          </div>
        )}
      </div>

      <div className="space-y-3">
        <p className="text-sm font-medium">If I buy more…</p>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="whatif-units" className="text-xs text-muted-foreground">
              Amount ({unitLabel})
            </Label>
            <Input
              id="whatif-units"
              inputMode="decimal"
              value={buyUnits}
              onChange={(e) => setBuyUnits(e.target.value)}
              className="num"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="whatif-buy-price" className="text-xs text-muted-foreground">
              At ({sym}/{unitLabel})
            </Label>
            <Input
              id="whatif-buy-price"
              inputMode="decimal"
              value={buyPrice}
              onChange={(e) => setBuyPrice(e.target.value)}
              className="num"
            />
          </div>
        </div>
        {ifBuy && (
          <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2.5 text-sm">
            <p className="num">
              New average <span className="font-medium">{moneyMajor(ifBuy.avgCost)}</span>/
              {unitLabel}
              <span className="text-muted-foreground"> (was {moneyMajor(summary.avgCost)})</span>
            </p>
            <p className="num mt-0.5 text-muted-foreground">
              Break-even{" "}
              {breakEvenMove != null && breakEvenMove > 0
                ? `needs +${breakEvenMove.toFixed(1)}% from today`
                : "already reached at today's price"}
              {feePerUnit > 0 && ` · incl. ~${moneyMajor(feePerUnit)}/${unitLabel} fees`}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
