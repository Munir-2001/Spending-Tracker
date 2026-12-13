"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Pencil, Plus, RefreshCw } from "lucide-react";

import { Reveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { StatTile } from "@/components/ui/stat-tile";
import { useAppData } from "@/components/transactions/transactions-provider";
import { LotDialog } from "@/components/assets/lot-dialog";
import { AssetDashboard } from "@/components/assets/dashboard/asset-dashboard";
import { goldGramPriceIn, TOLA_GRAMS, unitsOf, type HoldingKind } from "@/lib/asset-dashboard";
import { coinTicker } from "@/lib/coins";
import { netWorthSnapshot } from "@/lib/compute";
import { toMajorUnits } from "@/lib/currency";
import type { Asset, AssetLot } from "@/lib/data";
import { formatMoney, formatRelativeDay } from "@/lib/format";
import { cn } from "@/lib/utils";

/** `/assets/gold` combines every gold holding into one dashboard. */
const ALL_GOLD = "gold";

type View = {
  title: string;
  subtitle: string;
  kind: HoldingKind;
  code: string;
  currency: string;
  holdings: Asset[];
  lots: AssetLot[];
  currentPrice: number;
  unitLabel: string;
};

export default function AssetDetailPage() {
  const { id } = useParams<{ id: string }>();
  const {
    assets,
    lots,
    usdGram,
    fx,
    baseCurrency,
    accounts,
    balanceOf,
    items,
    openEditAsset,
    addLot,
    saveLot,
    deleteLot,
    refreshGold,
    goldPricedAt,
  } = useAppData();
  const [lotOpen, setLotOpen] = useState(false);
  const [lotAsset, setLotAsset] = useState<Asset | null>(null);
  const [editingLot, setEditingLot] = useState<AssetLot | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const assetsById = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const asset = id === ALL_GOLD ? null : assetsById.get(id) ?? null;
  const view = useMemo(
    () => buildView(id, asset, assets, lots, usdGram, fx, baseCurrency),
    [id, asset, assets, lots, usdGram, fx, baseCurrency]
  );
  const netWorth = netWorthSnapshot(accounts, balanceOf, assets, items, fx).value;

  function openLot(target: Asset, lot: AssetLot | null) {
    setLotAsset(target);
    setEditingLot(lot);
    setLotOpen(true);
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await refreshGold();
    } finally {
      setRefreshing(false);
    }
  }

  if (id !== ALL_GOLD && !asset) {
    return (
      <div className="mx-auto max-w-3xl px-5 py-14 md:px-8">
        <EmptyState
          title="Asset not found"
          description="It may have been deleted, or it belongs to another workspace."
          action={
            <Button asChild variant="outline">
              <Link href="/assets">Back to assets</Link>
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-5 py-10 md:px-8 md:py-14">
      <Reveal>
        <Link
          href="/assets"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          Assets
        </Link>
        <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className="display truncate text-3xl tracking-tight md:text-4xl">
              {view?.title ?? asset?.name}
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {view?.subtitle ?? asset?.note ?? "Manually valued asset"}
              {view && goldPricedAt && ` · priced ${formatRelativeDay(goldPricedAt)}`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {view && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={handleRefresh}
                disabled={refreshing}
              >
                <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
                {refreshing ? "Updating…" : "Refresh price"}
              </Button>
            )}
            {asset && view && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openLot(asset, null)}>
                <Plus className="size-4" />
                Add purchase
              </Button>
            )}
            {asset && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openEditAsset(asset)}>
                <Pencil className="size-4" />
                Edit
              </Button>
            )}
          </div>
        </div>
      </Reveal>

      <div className="mt-8">
        {view ? (
          <AssetDashboard
            kind={view.kind}
            code={view.code}
            currency={view.currency}
            lots={view.lots}
            currentPrice={view.currentPrice}
            unitLabel={view.unitLabel}
            netWorth={netWorth}
            fx={fx}
            assetName={
              view.holdings.length > 1 ? (aid) => assetsById.get(aid)?.name : undefined
            }
            onEditLot={(lot) => {
              const owner = assetsById.get(lot.assetId);
              if (owner) openLot(owner, lot);
            }}
          />
        ) : asset ? (
          <ManualAsset asset={asset} baseCurrency={baseCurrency} fxToBase={fx.toBase} />
        ) : (
          <EmptyState
            title="No gold yet"
            description="Add a gold holding on the Assets page to see its dashboard here."
            action={
              <Button asChild variant="outline">
                <Link href="/assets">Back to assets</Link>
              </Button>
            }
          />
        )}
      </div>

      <LotDialog
        open={lotOpen}
        onOpenChange={setLotOpen}
        asset={lotAsset}
        editing={editingLot}
        onCreate={addLot}
        onSave={saveLot}
        onDelete={deleteLot}
      />
    </div>
  );
}

/**
 * Resolve what the dashboard shows: all gold combined, one gold holding, or one
 * live-priced coin. Null for manually valued assets (no market price to chart).
 */
function buildView(
  id: string,
  asset: Asset | null,
  assets: Asset[],
  lots: AssetLot[],
  usdGram: number | null,
  fx: Parameters<typeof goldGramPriceIn>[2],
  baseCurrency: string
): View | null {
  const isGold = (a: Asset) => a.symbol === "XAU";
  const isCoin = (a: Asset) => a.type === "crypto" && !!a.symbol && a.symbol !== "XAU";

  const holdings =
    id === ALL_GOLD ? assets.filter(isGold) : asset && (isGold(asset) || isCoin(asset)) ? [asset] : [];
  if (holdings.length === 0) return null;

  const ids = new Set(holdings.map((h) => h.id));
  const held = lots.filter((l) => ids.has(l.assetId));
  const currencies = new Set(holdings.map((h) => h.currency));
  const currency = currencies.size === 1 ? holdings[0].currency : baseCurrency;

  if (isGold(holdings[0])) {
    const gram = goldGramPriceIn(currency, usdGram, fx);
    // Fallback when the live spot hasn't loaded: last-known value per unit.
    const units = held.reduce((s, l) => s + unitsOf(l, "gold"), 0);
    const worth = holdings.reduce((s, h) => s + fx.convert(h.value, h.currency, currency), 0);
    const currentPrice =
      gram != null ? gram * TOLA_GRAMS : units ? toMajorUnits(worth, currency) / units : 0;
    const totalTola = units.toLocaleString(undefined, { maximumFractionDigits: 2 });
    return {
      title: id === ALL_GOLD ? "All gold" : holdings[0].name,
      subtitle:
        id === ALL_GOLD
          ? `${holdings.length} holdings · ${totalTola} tola (24K-equivalent)`
          : `Gold · ${totalTola} tola (24K-equivalent)`,
      kind: "gold",
      code: "xau",
      currency,
      holdings,
      lots: held,
      currentPrice,
      unitLabel: "tola",
    };
  }

  const coin = holdings[0];
  const ticker = coinTicker(coin.symbol);
  return {
    title: coin.name,
    subtitle: `Crypto · ${(coin.quantity ?? 0).toLocaleString(undefined, { maximumFractionDigits: 8 })} ${ticker}`,
    kind: "crypto",
    code: ticker.toLowerCase(),
    currency: coin.currency,
    holdings,
    lots: held,
    currentPrice: coin.quantity ? toMajorUnits(coin.value, coin.currency) / coin.quantity : 0,
    unitLabel: ticker,
  };
}

/** Property, vehicles, cash etc. — no market feed, so just the current value. */
function ManualAsset({
  asset,
  baseCurrency,
  fxToBase,
}: {
  asset: Asset;
  baseCurrency: string;
  fxToBase: (minor: number, from: string) => number;
}) {
  const inBase = fxToBase(asset.value, asset.currency);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <StatTile accent label="Current value" value={formatMoney(asset.value, { currency: asset.currency })} />
        {asset.currency !== baseCurrency && (
          <StatTile label={`In ${baseCurrency}`} value={formatMoney(inBase, { currency: baseCurrency })} />
        )}
        {asset.costBasis != null && asset.costBasis > 0 && (
          <StatTile
            label="Gain / loss"
            tone={asset.value >= asset.costBasis ? "income" : "expense"}
            value={formatMoney(asset.value - asset.costBasis, { currency: asset.currency, signed: true })}
          />
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        This asset is valued by hand, so there&apos;s no market price history to chart. Use Edit to
        update its value.
      </p>
    </div>
  );
}
