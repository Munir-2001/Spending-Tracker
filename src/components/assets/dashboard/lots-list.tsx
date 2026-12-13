"use client";

import { Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { LotRow } from "@/lib/asset-dashboard";
import { toMinorUnits } from "@/lib/currency";
import type { AssetLot } from "@/lib/data";
import { formatDate, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

const fmtUnits = (n: number, digits: number) =>
  n.toLocaleString(undefined, { maximumFractionDigits: digits });

/** Every purchase with what it's worth now, how long it's been held, and zakat timing. */
export function LotsList({
  rows,
  currency,
  unitLabel,
  unitDigits,
  assetName,
  onEdit,
}: {
  rows: LotRow[];
  currency: string;
  unitLabel: string;
  unitDigits: number;
  /** Names the holding a lot belongs to (useful on the combined "All gold" view). */
  assetName?: (assetId: string) => string | undefined;
  onEdit: (lot: AssetLot) => void;
}) {
  const money = (minor: number, signed = false) => formatMoney(minor, { currency, signed });

  if (rows.length === 0)
    return <p className="px-5 py-6 text-sm text-muted-foreground">No purchases recorded yet.</p>;

  return (
    <ul className="divide-y divide-border/50">
      {rows.map((r) => (
        <li key={r.id} className="flex items-start gap-3 px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">
              <span className="num">
                {fmtUnits(r.units, unitDigits)} {unitLabel}
              </span>
              <span className="font-normal text-muted-foreground">
                {" "}
                · {formatDate(r.date)}
                {assetName?.(r.assetId) ? ` · ${assetName(r.assetId)}` : ""}
              </span>
            </p>
            <p className="num mt-0.5 text-xs text-muted-foreground">
              Paid {money(r.cost)} ({money(toMinorUnits(r.pricePaid, currency))}/{unitLabel}
              {r.fees > 0 ? `, incl. ${money(r.fees)} fees` : ""}) · now {money(r.value)}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Held {r.daysHeld} {r.daysHeld === 1 ? "day" : "days"} ·{" "}
              {r.hawlReached ? (
                <span className="font-medium text-warning">Zakat year completed</span>
              ) : (
                <>Zakat year completes {formatDate(r.hawlDate)}</>
              )}
            </p>
            {r.note && (
              <p className="mt-0.5 truncate text-[11px] italic text-muted-foreground/80">{r.note}</p>
            )}
          </div>
          <div className="text-right">
            <p
              className={cn(
                "num text-sm font-medium tabular-nums",
                r.pl >= 0 ? "text-income" : "text-expense"
              )}
            >
              {money(r.pl, true)}
            </p>
            {r.plPct != null && (
              <p
                className={cn(
                  "num text-[11px] tabular-nums",
                  r.pl >= 0 ? "text-income" : "text-expense"
                )}
              >
                {r.pl >= 0 ? "+" : ""}
                {r.plPct.toFixed(1)}%
              </p>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-muted-foreground"
            aria-label="Edit purchase"
            onClick={() => onEdit(r.source)}
          >
            <Pencil className="size-3.5" />
          </Button>
        </li>
      ))}
    </ul>
  );
}
