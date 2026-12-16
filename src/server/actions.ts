"use server";

import { randomUUID } from "node:crypto";
import { cache } from "react";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import * as db from "@/server/db";
import {
  getUserId,
  getActiveWorkspaceId,
  DEMO_WORKSPACE_ID,
} from "@/server/workspace";
import { createAdminClient } from "@/lib/supabase/admin";
import { enc, dec, hashToken } from "@/server/crypto";
import {
  accountToUi,
  assetToUi,
  categoryToUi,
  clientToUi,
  invoiceLineToUi,
  invoiceToUi,
  paymentAccountToUi,
  lineToUi,
  snapshotToUi,
  transactionToUi,
} from "@/server/mappers";
import * as v from "@/server/validation";
import { createClient } from "@/lib/supabase/server";
import { SUPABASE_CONFIGURED } from "@/lib/supabase/config";
import {
  type AccountRow,
  type AssetRow,
  type AssetLotRow,
  type NewAssetLotInput,
  type FeedbackRow,
  type NewFeedbackInput,
  type BudgetRow,
  type CategoryRow,
  type GoalRow,
  type EventRow,
  type NewEventInput,
  type NewAccountInput,
  type NewAssetInput,
  type NewCategoryInput,
  type NewGoalInput,
  type NewRecurringInput,
  type NewTransactionInput,
  type RecurringRow,
  type RepaymentInput,
  type TransferInput,
  type TransactionLineRow,
  type TransactionRow,
  type OrganizationRow,
  type ClientRow,
  type InvoiceRow,
  type InvoiceLineRow,
  type InvoiceStatus,
  type InvoiceFieldPrefs,
  type PaymentAccountRow,
  type SubscriptionRow,
  type NewClientInput,
  type NewInvoiceInput,
  type NewPaymentAccountInput,
  type InvoicePaymentInput,
  type TableMap,
  type TableName,
} from "@/lib/schema";
import type {
  Account,
  Asset,
  AssetLot,
  Budget,
  Category,
  Client,
  Feedback,
  Goal,
  SpendEvent,
  Invoice,
  PaymentAccount,
  NetWorthSnapshot,
  RecurringRule,
  Transaction,
  TransactionItem,
  Workspace,
} from "@/lib/data";
import { DEFAULT_BASE_CURRENCY, DEFAULT_RATES, toMinorUnits } from "@/lib/currency";
import { partialSale } from "@/lib/compute";
import {
  cleanInvoiceNumber,
  draftNumber,
  invoiceTotals,
  isDraftNumber,
  lineAmount,
  nextIssuedNumber,
  normalizeInvoicePrefs,
} from "@/lib/invoice";
import { keepIfEmpty } from "@/lib/patch";
import { entitlementFrom, type Entitlement } from "@/lib/entitlement";
import { goldValueMajor, gramsOf, GRAMS_PER_UNIT } from "@/lib/gold";
import { fundingOutflow, isLotPriced } from "@/lib/asset-funding";
import {
  getUsdGoldQuote,
  getUsdSilverQuote,
  getCryptoPricesUsd,
  getFxRatesUsd,
} from "@/server/prices";

/**
 * The current authenticated user's id (or the demo user in local mode).
 * Memoized per-request so the ownership-scoped wrappers below can call it freely
 * without repeated session lookups.
 */
/**
 * Update/delete a row scoped to the current user. This re-verifies ownership in
 * the data layer — the query itself carries `user_id = auth user` — so a server
 * action can never mutate another user's row, independent of RLS or any
 * middleware check. Every id-based mutation on a user-owned table goes through
 * these; only parent-scoped child tables (transaction_lines) use raw db calls.
 */
async function updateOwned<T extends TableName>(
  table: T,
  id: string,
  patch: Partial<TableMap[T]>
): Promise<TableMap[T] | null> {
  return db.update(table, id, patch, await getUserId());
}
async function removeOwned<T extends TableName>(table: T, id: string): Promise<boolean> {
  return db.remove(table, id, await getUserId());
}


/** Name + email of the signed-in user, for the sidebar. */
export async function getCurrentUser(): Promise<{
  name: string;
  email: string;
} | null> {
  if (!SUPABASE_CONFIGURED) return { name: "You", email: "Local demo" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  return {
    name:
      (user.user_metadata?.full_name as string) ||
      (user.user_metadata?.name as string) ||
      user.email?.split("@")[0] ||
      "You",
    email: user.email ?? "",
  };
}

/**
 * The signed-in user's Pro entitlement — the single gate for paid features.
 * Read from the `subscriptions` table (source of truth, written only by the
 * Stripe webhook; never `profiles.plan`, which is user-writable). Memoized
 * per-request. In local file mode there's no billing, so the demo user gets
 * full access.
 */
export const getEntitlement = cache(async (): Promise<Entitlement> => {
  // Free-for-everyone launch mode: until we choose to monetize, the whole app is
  // unlocked for every user. Flip NEXT_PUBLIC_PAYWALL_ENABLED=1 to enforce real
  // subscription entitlement (paywall, Stripe gating, and requirePro all wake up).
  if (process.env.NEXT_PUBLIC_PAYWALL_ENABLED !== "1") {
    return { pro: true, trialing: false, founding: false };
  }
  if (!SUPABASE_CONFIGURED) return { pro: true, trialing: false, founding: true };
  const userId = await getUserId();
  const rows = (await db.selectWhere("subscriptions", {
    user_id: userId,
  })) as SubscriptionRow[];
  return entitlementFrom(rows[0] ?? null);
});

/** Throw a friendly error from a server action if the caller isn't Pro. */
async function requirePro(): Promise<void> {
  const { pro } = await getEntitlement();
  if (!pro) {
    throw new Error(
      "Ledger Pro is required to send invoices, export PDFs, and share pay links. Upgrade to continue."
    );
  }
}

export async function signOut() {
  if (!SUPABASE_CONFIGURED) return redirect("/");
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/"); // back to the landing
}

// Row → UI mappers live in @/server/mappers (shared with the snapshot cron).

// Default reimbursement/transfer columns for new rows.
const noReimburse = {
  reimburse_person: null,
  reimburse_amount: 0,
  reimburse_note: null,
  reimburse_settled: false,
  reimburse_settled_at: null,
  is_reimbursement: false,
  is_transfer: false,
  not_income: false,
  settles_id: null,
} as const;

const byDateDesc = (a: Transaction, b: Transaction) =>
  b.date.localeCompare(a.date) || b.id.localeCompare(a.id);

// ── Reads ───────────────────────────────────────────────────────────────────
export async function listAccounts(): Promise<Account[]> {
  const rows = await db.selectAll("accounts");
  return rows.map(accountToUi);
}

export async function listCategories(): Promise<Category[]> {
  const rows = await db.selectAll("categories");
  return rows.map(categoryToUi);
}

// ── Assets ──────────────────────────────────────────────────────────────────
// Market-priced (gold) columns pulled from an input; null for manual assets.
function marketFields(input: NewAssetInput) {
  return {
    symbol: input.symbol ?? null,
    quantity: input.quantity ?? null,
    unit: input.unit ?? null,
    karat: input.karat ?? null,
    cost_basis: input.costBasis ?? null,
  };
}

function revalidateAssetViews() {
  revalidatePath("/");
  revalidatePath("/assets");
  revalidatePath("/accounts");
  revalidatePath("/reports");
}

export async function listAssets(): Promise<Asset[]> {
  const rows = await db.selectAll("assets");
  return rows.map(assetToUi);
}

/** A new asset plus, for a gold/crypto first purchase with "Paid from", the
 *  outflow posted on the paying account. */
export async function createAsset(
  raw: NewAssetInput
): Promise<{ asset: Asset; funding: Transaction | null }> {
  const input = v.assetInput.parse(raw) as NewAssetInput;
  const userId = await getUserId();
  const now = new Date().toISOString();
  const row: AssetRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    name: enc(input.name)!,
    type: input.type,
    value: input.value,
    currency: input.currency,
    note: enc(input.note),
    ...marketFields(input),
    created_at: now,
    updated_at: now,
  };
  await db.insert("assets", row);
  let funding: Transaction | null = null;
  // For a market-priced holding (gold or crypto), record the opening purchase as
  // its first lot so the asset never exists without a lot backing its cost basis.
  if (input.symbol && input.firstLot && input.quantity) {
    const { rates } = await getSettings();
    const fl = input.firstLot;
    const lot: AssetLotRow = {
      id: randomUUID(),
      user_id: userId,
      org_id: null,
      asset_id: row.id,
      date: fl.date,
      quantity: input.quantity,
      unit: input.unit ?? null,
      karat: input.karat ?? null,
      gold_cost: fl.goldCost,
      commission: fl.commission,
      tax: fl.tax,
      cost_basis: fl.goldCost + fl.commission + fl.tax,
      currency: input.currency,
      purchase_fx_rate: rates[input.currency] ?? null,
      note: null,
      created_at: now,
      updated_at: now,
    };
    await db.insert("asset_lots", lot);
    const sync = await syncLotFunding(lot, fl.fundingAccountId ?? null);
    if (sync.fundingTxnId) {
      await updateOwned("asset_lots", lot.id, { funding_txn_id: sync.fundingTxnId });
      funding = sync.funding;
      revalidateTxnViews();
    }
  }
  revalidateAssetViews();
  return { asset: assetToUi(row), funding };
}

export async function updateAsset(
  id: string,
  raw: NewAssetInput
): Promise<Asset | null> {
  const input = v.assetInput.parse(raw) as NewAssetInput;
  v.idInput.parse(id);
  const updated = await updateOwned("assets", id, {
    name: enc(input.name)!,
    type: input.type,
    value: input.value,
    currency: input.currency,
    ...marketFields(input),
    updated_at: new Date().toISOString(),
    ...keepIfEmpty({ note: enc(input.note) }),
  });
  revalidateAssetViews();
  return updated ? assetToUi(updated) : null;
}

export async function deleteAsset(id: string): Promise<void> {
  v.idInput.parse(id);
  await removeOwned("assets", id);
  revalidateAssetViews();
}

/**
 * Re-price every market-priced (gold) asset from the live spot and persist the
 * new market value. We fetch the international XAU/USD spot once and convert
 * into each holding's own currency using the user's FX rates — so gold is
 * benchmarked in USD and the user controls the conversion. Values each purchase
 * lot individually so mixed-karat holdings price correctly.
 *
 * Returns the refreshed assets, when they were priced, whether a live fetch
 * happened (false = no API key / offline, values are last-known), and the raw
 * USD per-gram price so the client can show exact USD P/L without a round-trip.
 * Safe to call with no gold assets.
 */
export async function refreshGoldPrices(force = false): Promise<{
  assets: Asset[];
  pricedAt: string | null;
  live: boolean;
  usdGram: number | null;
}> {
  const rows = await db.selectAll("assets");
  const gold = rows.filter((r) => r.symbol === "XAU" && r.quantity && r.quantity > 0);
  const crypto = rows.filter(
    (r) => r.type === "crypto" && r.symbol && r.symbol !== "XAU" && r.quantity && r.quantity > 0
  );
  if (gold.length === 0 && crypto.length === 0)
    return { assets: rows.map(assetToUi), pricedAt: null, live: false, usdGram: null };

  const { rates } = await getSettings();
  const usdRate = rates.USD ?? 1;
  const now = new Date().toISOString();
  let pricedAt: string | null = null;
  let live = false;
  let usdGram: number | null = null;

  // ── Gold: international spot × grams × purity, per lot (mixed-karat safe) ──
  if (gold.length > 0) {
    const usd = await getUsdGoldQuote(force);
    if (usd) {
      usdGram = usd.gram24k;
      pricedAt = usd.at;
      // Fetched within the last minute ⇒ this call hit the API (not just cache).
      if (Date.now() - Date.parse(usd.at) < 60_000) live = true;
      const allLots = await db.selectAll("asset_lots");
      const lotsByAsset = new Map<string, AssetLotRow[]>();
      for (const l of allLots) {
        const arr = lotsByAsset.get(l.asset_id) ?? [];
        arr.push(l);
        lotsByAsset.set(l.asset_id, arr);
      }
      for (const r of gold) {
        const gramPrice = (usd.gram24k * usdRate) / (rates[r.currency] ?? 1);
        const lots = lotsByAsset.get(r.id) ?? [];
        let major = 0;
        if (lots.length > 0)
          for (const l of lots)
            major += goldValueMajor(l.quantity, l.unit ?? "tola", l.karat, gramPrice);
        else major = goldValueMajor(r.quantity!, r.unit ?? "tola", r.karat, gramPrice);
        await updateOwned("assets", r.id, { value: toMinorUnits(major, r.currency), updated_at: now });
      }
    }
  }

  // ── Crypto: live coin price × quantity, converted to the asset's currency ──
  if (crypto.length > 0) {
    const ids = [...new Set(crypto.map((r) => r.symbol!))];
    const prices = await getCryptoPricesUsd(ids, force);
    if (Object.keys(prices).length > 0) {
      if (!pricedAt) pricedAt = now;
      if (force) live = true; // an explicit refresh bypassed the cache
      for (const r of crypto) {
        const coinUsd = prices[r.symbol!];
        if (coinUsd == null) continue;
        const coinPrice = (coinUsd * usdRate) / (rates[r.currency] ?? 1);
        await updateOwned("assets", r.id, {
          value: toMinorUnits(r.quantity! * coinPrice, r.currency),
          updated_at: now,
        });
      }
    }
  }

  revalidateAssetViews();
  const updated = await db.selectAll("assets");
  return { assets: updated.map(assetToUi), pricedAt, live, usdGram };
}

// ── Asset lots (per-purchase gold) ───────────────────────────────────────────
function lotToUi(r: AssetLotRow): AssetLot {
  return {
    id: r.id,
    assetId: r.asset_id,
    date: r.date,
    quantity: r.quantity,
    unit: r.unit,
    karat: r.karat ?? null,
    goldCost: r.gold_cost,
    commission: r.commission,
    tax: r.tax,
    costBasis: r.cost_basis,
    currency: r.currency,
    purchaseFxRate: r.purchase_fx_rate ?? null,
    note: dec(r.note),
    fundingTxnId: r.funding_txn_id ?? null,
  };
}

/** A lot mutation plus what changed on the paying account's side, so the client
 *  can update both the holding and the bank balance without a reload. */
export type LotChange = {
  lot: AssetLot;
  funding: Transaction | null; // the linked outflow as it now stands
  removedTxnId: string | null; // an outflow that was deleted (unlinked / lot removed)
};

/**
 * Keep a lot's "Paid from" outflow in step with the lot. Buying an asset from a
 * bank account is an asset swap (Dr Asset / Cr Bank), so the outflow is flagged
 * is_transfer: it moves the balance but never counts as spending. With no
 * account, any existing outflow is removed. Returns the row to write back on the
 * lot (`funding_txn_id`) alongside the client-facing change.
 */
async function syncLotFunding(
  lot: AssetLotRow,
  fundingAccountId: string | null
): Promise<{ fundingTxnId: string | null; funding: Transaction | null; removedTxnId: string | null }> {
  const existing = lot.funding_txn_id
    ? await db.findById("transactions", lot.funding_txn_id)
    : null;

  if (!fundingAccountId) {
    if (existing) await removeOwned("transactions", existing.id);
    return { fundingTxnId: null, funding: null, removedTxnId: existing?.id ?? null };
  }

  // RLS-scoped read: only the caller's own account can pay for their lot.
  const account = await db.findById("accounts", fundingAccountId);
  if (!account || account.is_group) throw new Error("Paying account not found");
  const [asset, { rates }] = await Promise.all([
    db.findById("assets", lot.asset_id),
    getSettings(),
  ]);
  const { amount, currency } = fundingOutflow(
    { costBasis: lot.cost_basis, currency: lot.currency },
    account.currency,
    rates
  );
  const now = new Date().toISOString();
  const fields = {
    account_id: account.id,
    date: lot.date,
    description: enc(`Bought ${dec(asset?.name) ?? "asset"}`)!,
    amount,
    currency,
    updated_at: now,
  };

  if (existing) {
    const updated = await updateOwned("transactions", existing.id, fields);
    return {
      fundingTxnId: existing.id,
      funding: updated ? transactionToUi(updated) : null,
      removedTxnId: null,
    };
  }

  const row: TransactionRow = {
    id: randomUUID(),
    user_id: lot.user_id,
    org_id: null,
    category_id: null,
    status: "posted",
    source: "manual",
    external_id: null,
    notes: null,
    ...noReimburse,
    is_transfer: true,
    created_at: now,
    ...fields,
  };
  await db.insert("transactions", row);
  return { fundingTxnId: row.id, funding: transactionToUi(row), removedTxnId: null };
}

/**
 * Local (file) mode has no SQL migration runner, so backfill a single lot for
 * any pre-existing gold asset that has none. Idempotent; no-op in Supabase mode
 * (the 0005 migration handles that there).
 */
async function ensureLotsForGold(): Promise<void> {
  if (SUPABASE_CONFIGURED) return;
  const assets = await db.selectAll("assets");
  const gold = assets.filter(
    (a) => a.symbol === "XAU" && a.quantity && a.quantity > 0 && a.unit
  );
  if (gold.length === 0) return;
  const lots = await db.selectAll("asset_lots");
  const haveLot = new Set(lots.map((l) => l.asset_id));
  const userId = await getUserId();
  const now = new Date().toISOString();
  for (const a of gold) {
    if (haveLot.has(a.id)) continue;
    const lot: AssetLotRow = {
      id: randomUUID(),
      user_id: userId,
      org_id: null,
      asset_id: a.id,
      date: (a.created_at ?? now).slice(0, 10),
      quantity: a.quantity!,
      unit: a.unit!,
      karat: a.karat ?? null,
      gold_cost: a.cost_basis ?? 0,
      commission: 0,
      tax: 0,
      cost_basis: a.cost_basis ?? 0,
      currency: a.currency,
      purchase_fx_rate: null,
      note: null,
      created_at: now,
      updated_at: now,
    };
    await db.insert("asset_lots", lot);
  }
}

export async function listAllLots(): Promise<AssetLot[]> {
  await ensureLotsForGold();
  const rows = await db.selectAll("asset_lots");
  return rows.map(lotToUi);
}

export async function listLots(assetId: string): Promise<AssetLot[]> {
  v.idInput.parse(assetId);
  const rows = await db.selectWhere("asset_lots", { asset_id: assetId });
  return rows.map(lotToUi);
}

/**
 * Recompute a market asset's aggregate quantity + cost basis from its lots.
 * Gold sums quantity in grams (never across raw units) and stores it as tola
 * with the most-recent lot's karat; crypto sums the raw coin quantity. `value`
 * is set to cost basis as a provisional floor — the live-price refresh overwrites.
 */
async function recomputeAssetFromLots(assetId: string): Promise<void> {
  const [lots, asset] = await Promise.all([
    db.selectWhere("asset_lots", { asset_id: assetId }),
    db.findById("assets", assetId),
  ]);
  const now = new Date().toISOString();
  if (lots.length === 0) {
    await updateOwned("assets", assetId, { quantity: 0, cost_basis: 0, updated_at: now });
    return;
  }
  const costBasis = lots.reduce((s, l) => s + l.cost_basis, 0);

  if (asset?.type === "crypto") {
    const quantity = lots.reduce((s, l) => s + l.quantity, 0);
    await updateOwned("assets", assetId, {
      quantity,
      unit: null,
      karat: null,
      cost_basis: costBasis,
      value: costBasis,
      updated_at: now,
    });
    return;
  }

  // Gold: sum in grams, store back as tola; carry the latest lot's karat.
  const totalGrams = lots.reduce((s, l) => s + gramsOf(l.quantity, l.unit ?? "tola"), 0);
  const latest = [...lots].sort((a, b) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : a.created_at < b.created_at ? 1 : -1
  )[0];
  await updateOwned("assets", assetId, {
    quantity: totalGrams / GRAMS_PER_UNIT.tola,
    unit: "tola",
    karat: latest.karat ?? null,
    cost_basis: costBasis,
    value: costBasis,
    updated_at: now,
  });
}

export async function createAssetLot(raw: NewAssetLotInput): Promise<LotChange> {
  const input = v.assetLotInput.parse(raw) as NewAssetLotInput;
  const userId = await getUserId();
  // Confirm the parent asset is the caller's own (RLS-scoped read) so a lot
  // can't be attached to another user's asset id.
  const parent = await db.findById("assets", input.assetId);
  if (!parent) throw new Error("Asset not found");
  const now = new Date().toISOString();
  const { rates } = await getSettings();
  const row: AssetLotRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    asset_id: input.assetId,
    date: input.date,
    quantity: input.quantity,
    unit: input.unit,
    karat: input.karat,
    gold_cost: input.goldCost,
    commission: input.commission,
    tax: input.tax,
    cost_basis: input.goldCost + input.commission + input.tax,
    currency: input.currency,
    // Pin the FX rate at purchase so USD P/L isolates gold movement, not PKR drift.
    purchase_fx_rate: rates[input.currency] ?? null,
    note: enc(input.note ?? null),
    created_at: now,
    updated_at: now,
  };
  await db.insert("asset_lots", row);
  const sync = await syncLotFunding(row, input.fundingAccountId ?? null);
  const saved = sync.fundingTxnId
    ? ((await updateOwned("asset_lots", row.id, { funding_txn_id: sync.fundingTxnId })) ?? row)
    : row;
  await recomputeAssetFromLots(input.assetId);
  revalidateAssetViews();
  if (sync.funding) revalidateTxnViews();
  return { lot: lotToUi(saved), funding: sync.funding, removedTxnId: null };
}

export async function updateAssetLot(
  id: string,
  raw: NewAssetLotInput
): Promise<LotChange | null> {
  const input = v.assetLotInput.parse(raw) as NewAssetLotInput;
  v.idInput.parse(id);
  const updated = await updateOwned("asset_lots", id, {
    date: input.date,
    quantity: input.quantity,
    unit: input.unit,
    karat: input.karat,
    gold_cost: input.goldCost,
    commission: input.commission,
    tax: input.tax,
    cost_basis: input.goldCost + input.commission + input.tax,
    currency: input.currency,
    updated_at: new Date().toISOString(),
    ...keepIfEmpty({ note: enc(input.note ?? null) }),
  });
  if (!updated) return null;
  const sync = await syncLotFunding(updated, input.fundingAccountId ?? null);
  const saved =
    sync.fundingTxnId !== (updated.funding_txn_id ?? null)
      ? ((await updateOwned("asset_lots", id, { funding_txn_id: sync.fundingTxnId })) ?? updated)
      : updated;
  await recomputeAssetFromLots(updated.asset_id);
  revalidateAssetViews();
  revalidateTxnViews();
  return { lot: lotToUi(saved), funding: sync.funding, removedTxnId: sync.removedTxnId };
}

/** Delete a purchase lot and its "Paid from" outflow. Returns the removed
 *  outflow's id (if any) so the client can drop it too. */
export async function deleteAssetLot(id: string): Promise<{ removedTxnId: string | null }> {
  v.idInput.parse(id);
  const existing = await db.findById("asset_lots", id);
  const sync = existing ? await syncLotFunding(existing, null) : null;
  await removeOwned("asset_lots", id);
  if (existing) await recomputeAssetFromLots(existing.asset_id);
  revalidateAssetViews();
  if (sync?.removedTxnId) revalidateTxnViews();
  return { removedTxnId: sync?.removedTxnId ?? null };
}

function revalidateCategoryViews() {
  revalidatePath("/");
  revalidatePath("/transactions");
  revalidatePath("/budgets");
  revalidatePath("/reports");
  revalidatePath("/ledger");
  revalidatePath("/settings");
}

export async function createCategory(raw: NewCategoryInput): Promise<Category> {
  const input = v.categoryInput.parse(raw) as NewCategoryInput;
  const userId = await getUserId();
  const row: CategoryRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    name: input.name,
    kind: input.kind,
    color: input.color,
    parent_id: input.parentId,
    created_at: new Date().toISOString(),
  };
  await db.insert("categories", row);
  revalidateCategoryViews();
  return categoryToUi(row);
}

export async function updateCategory(
  id: string,
  raw: NewCategoryInput
): Promise<Category | null> {
  const input = v.categoryInput.parse(raw) as NewCategoryInput;
  v.idInput.parse(id);
  const updated = await updateOwned("categories", id, {
    name: input.name,
    kind: input.kind,
    color: input.color,
    parent_id: input.parentId,
  });
  revalidateCategoryViews();
  return updated ? categoryToUi(updated) : null;
}

/**
 * Delete a category. Anything referencing it is made "uncategorized" rather
 * than deleted: transactions + line items get category_id = null, and any
 * budget for the category is removed.
 */
export async function deleteCategory(id: string): Promise<void> {
  v.idInput.parse(id);
  const txns = (
    await db.selectAll("transactions")
  ).filter((t) => t.category_id === id);
  for (const t of txns) await updateOwned("transactions", t.id, { category_id: null });

  const lines = (await db.selectAll("transaction_lines")).filter(
    (l) => l.category_id === id
  );
  for (const l of lines) await db.update("transaction_lines", l.id, { category_id: null });

  const budgets = await db.selectWhere("budgets", { category_id: id });
  for (const b of budgets) await removeOwned("budgets", b.id);

  // Promote any sub-categories to top-level rather than orphaning them.
  const children = await db.selectWhere("categories", { parent_id: id });
  for (const c of children) await updateOwned("categories", c.id, { parent_id: null });

  await removeOwned("categories", id);
  revalidateCategoryViews();
}

export async function listTransactions(): Promise<Transaction[]> {
  const [rows, lines] = await Promise.all([
    db.selectAll("transactions"),
    db.selectAll("transaction_lines"),
  ]);
  const linesByTxn = new Map<string, TransactionItem[]>();
  for (const l of lines) {
    const list = linesByTxn.get(l.transaction_id) ?? [];
    list.push(lineToUi(l));
    linesByTxn.set(l.transaction_id, list);
  }
  return rows
    .map((r) => transactionToUi(r, linesByTxn.get(r.id)))
    .sort(byDateDesc);
}

/**
 * Persisted net-worth history (oldest → newest). These are point-in-time
 * captures anchored at their `asOf` date — unlike a live recomputation, they
 * don't shift when FX rates are refreshed. RLS scopes them to the current user.
 */
export async function listNetWorthSnapshots(): Promise<NetWorthSnapshot[]> {
  const rows = await db.selectAll("net_worth_snapshots");
  return rows.map(snapshotToUi).sort((a, b) => a.asOf.localeCompare(b.asOf));
}

// ── Writes ──────────────────────────────────────────────────────────────────
export async function createAccount(raw: NewAccountInput): Promise<Account> {
  const input = v.accountInput.parse(raw) as NewAccountInput;
  const userId = await getUserId();
  const now = new Date().toISOString();
  const row: AccountRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    parent_id: input.parentId,
    is_group: input.isGroup,
    code: null,
    name: enc(input.name)!,
    type: input.type,
    subtype: input.isGroup ? null : input.subtype,
    normal_balance: input.type === "asset" ? "debit" : "credit",
    institution: enc(input.institution),
    mask: null,
    account_number: input.isGroup ? null : enc(input.accountNumber),
    swift: input.isGroup ? null : (input.swift ?? null),
    iban: input.isGroup ? null : enc(input.iban ?? null),
    branch: input.isGroup ? null : enc(input.branch ?? null),
    currency: input.currency,
    opening_balance: input.isGroup ? 0 : input.openingBalance,
    is_active: true,
    created_at: now,
  };

  await db.insert("accounts", row);
  revalidatePath("/");
  revalidatePath("/accounts");
  return accountToUi(row);
}

export async function updateAccount(
  id: string,
  raw: NewAccountInput
): Promise<Account | null> {
  const input = v.accountInput.parse(raw) as NewAccountInput;
  v.idInput.parse(id);
  const base: Partial<AccountRow> = {
    parent_id: input.parentId,
    is_group: input.isGroup,
    name: enc(input.name)!,
    type: input.type,
    subtype: input.isGroup ? null : input.subtype,
    normal_balance: input.type === "asset" ? "debit" : "credit",
    currency: input.currency,
    opening_balance: input.isGroup ? 0 : input.openingBalance,
  };
  // Bank details: a group clears them explicitly; a real account preserves any
  // field left blank so an edit never wipes a saved value (see keepIfEmpty).
  const bankText: Partial<AccountRow> = input.isGroup
    ? { institution: null, account_number: null, swift: null, iban: null, branch: null }
    : keepIfEmpty({
        institution: enc(input.institution),
        account_number: enc(input.accountNumber),
        swift: input.swift ?? null,
        iban: enc(input.iban ?? null),
        branch: enc(input.branch ?? null),
      });
  const updated = await updateOwned("accounts", id, { ...base, ...bankText });
  revalidatePath("/");
  revalidatePath("/accounts");
  return updated ? accountToUi(updated) : null;
}

/**
 * Delete an account. Any direct children are promoted to top-level (un-nested)
 * rather than deleted, so a group can be removed without losing its banks.
 */
export async function deleteAccount(id: string): Promise<void> {
  v.idInput.parse(id);
  const children = await db.selectWhere("accounts", { parent_id: id });
  for (const child of children) await updateOwned("accounts", child.id, { parent_id: null });
  await removeOwned("accounts", id);
  revalidatePath("/");
  revalidatePath("/accounts");
}

/** Build line rows for a transaction; returns [rows, uiItems, total]. */
function buildLines(
  transactionId: string,
  input: NewTransactionInput,
  now: string
): { rows: TransactionLineRow[]; items: TransactionItem[]; total: number } {
  if (!input.items || input.items.length === 0)
    return { rows: [], items: [], total: input.amount };

  const rows: TransactionLineRow[] = input.items.map((it) => ({
    id: randomUUID(),
    transaction_id: transactionId,
    category_id: it.categoryId || null, // "" → null (uuid column)
    description: enc(it.description) ?? "",
    amount: it.amount,
    reimbursable: it.reimbursable ?? false,
    created_at: now,
  }));
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return { rows, items: rows.map(lineToUi), total };
}

/** external_id for an idempotent write (null when no key was sent). */
const idemExternalId = (key: string | undefined, part = "") =>
  key ? hashToken(`idem:${key}${part}`) : null;

/** The row already saved under an idempotency external_id, if any. */
async function findByExternalId(ext: string | null): Promise<TransactionRow | null> {
  if (!ext) return null;
  const [row] = await db.selectWhere("transactions", { external_id: ext });
  return row ?? null;
}

const isUniqueViolation = (err: unknown) =>
  (err as { code?: string } | null)?.code === "23505";

export async function createTransaction(
  raw: NewTransactionInput
): Promise<Transaction> {
  const input = v.transactionInput.parse(raw) as NewTransactionInput;
  const userId = await getUserId();
  const account = await db.findById("accounts", input.accountId);
  const currency = input.currency || account?.currency || "USD";
  const now = new Date().toISOString();
  const id = randomUUID();
  const split = Boolean(input.items && input.items.length);
  const { rows: lineRows, items, total } = buildLines(id, input, now);

  // Same key sent again (double-click, reopened assistant card, retry) →
  // return what was already saved instead of creating a duplicate.
  const ext = idemExternalId(input.idempotencyKey);
  const existing = await findByExternalId(ext);
  if (existing) return transactionToUi(existing);

  const row: TransactionRow = {
    id,
    user_id: userId,
    org_id: null,
    account_id: input.accountId,
    category_id: split ? null : input.categoryId || null,
    date: input.date,
    description: enc(input.merchant)!,
    amount: split ? total : input.amount,
    currency,
    status: "posted",
    source: "manual",
    external_id: ext,
    notes: null,
    ...noReimburse,
    reimburse_person: enc(input.reimbursement?.person ?? null),
    reimburse_amount: input.reimbursement?.amount ?? 0,
    reimburse_note: enc(input.reimbursement?.note ?? null),
    not_income: input.notIncome ?? false,
    // Only written when set, so saving still works before migration 0024 runs.
    ...(input.eventId && { event_id: await ownedEventId(input.eventId) }),
    created_at: now,
    updated_at: now,
  };

  try {
    await db.insert("transactions", row);
  } catch (err) {
    // Two identical requests raced: the unique index kept one — return it.
    const dup = isUniqueViolation(err) ? await findByExternalId(ext) : null;
    if (dup) return transactionToUi(dup);
    throw err;
  }
  for (const l of lineRows) await db.insert("transaction_lines", l);
  revalidateTxnViews();
  return transactionToUi(row, items);
}

export async function updateTransaction(
  id: string,
  raw: NewTransactionInput
): Promise<Transaction | null> {
  const input = v.transactionInput.parse(raw) as NewTransactionInput;
  v.idInput.parse(id);
  const account = await db.findById("accounts", input.accountId);
  const currency = input.currency || account?.currency || "USD";
  const now = new Date().toISOString();
  const split = Boolean(input.items && input.items.length);
  const eventPatch = await eventLinkPatch(id, input.eventId);
  const { rows: lineRows, items, total } = buildLines(id, input, now);

  // Replace any existing line items.
  const existing = await db.selectWhere("transaction_lines", { transaction_id: id });
  for (const l of existing) await db.remove("transaction_lines", l.id);
  for (const l of lineRows) await db.insert("transaction_lines", l);

  const updated = await updateOwned("transactions", id, {
    account_id: input.accountId,
    category_id: split ? null : input.categoryId || null,
    date: input.date,
    description: enc(input.merchant)!,
    amount: split ? total : input.amount,
    currency,
    reimburse_person: enc(input.reimbursement?.person ?? null),
    reimburse_amount: input.reimbursement?.amount ?? 0,
    reimburse_note: enc(input.reimbursement?.note ?? null),
    not_income: input.notIncome ?? false,
    ...eventPatch,
    updated_at: now,
  });
  revalidateTxnViews();
  return updated ? transactionToUi(updated, items) : null;
}

/**
 * Record a refund for a reimbursable expense: mark it settled and post an
 * inflow back to the account flagged so it is NOT counted as income.
 */
export async function settleReimbursement(
  transactionId: string
): Promise<{ updated: Transaction | null; inflow: Transaction | null }> {
  v.idInput.parse(transactionId);
  const userId = await getUserId();
  const txn = await db.findById("transactions", transactionId);
  if (!txn || !txn.reimburse_amount) return { updated: null, inflow: null };
  const now = new Date().toISOString();

  const updated = await updateOwned("transactions", transactionId, {
    reimburse_settled: true,
    reimburse_settled_at: now,
  });

  const person = dec(txn.reimburse_person);
  const inflow: TransactionRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    account_id: txn.account_id,
    category_id: null,
    date: now.slice(0, 10),
    description: enc(`Reimbursement${person ? ` from ${person}` : ""}`)!,
    amount: Math.abs(txn.reimburse_amount),
    currency: txn.currency,
    status: "posted",
    source: "manual",
    external_id: null,
    notes: enc(`Refund for: ${dec(txn.description)}`),
    ...noReimburse,
    is_reimbursement: true,
    created_at: now,
    updated_at: now,
  };
  await db.insert("transactions", inflow);

  revalidateTxnViews();
  return {
    updated: updated ? transactionToUi(updated) : null,
    inflow: transactionToUi(inflow),
  };
}

/**
 * Record an incoming repayment against a reimbursable expense. The inflow is
 * flagged so it is NOT income. Supports:
 *  - cross-currency repayments (`fxRate` = claim units per 1 received unit),
 *  - partial repayments (`settle: false` leaves the rest still owed),
 *  - linking an inflow the user already recorded (`existingId`) instead of
 *    posting a second one, so the money is never counted twice.
 */
export async function recordRepayment(
  raw: RepaymentInput
): Promise<{ updated: Transaction | null; inflow: Transaction | null }> {
  const input = v.repaymentInput.parse(raw) as RepaymentInput;
  const userId = await getUserId();
  const claim = await db.findById("transactions", input.claimId);
  if (!claim || claim.user_id !== userId || !claim.reimburse_amount)
    throw new Error("Reimbursement not found.");
  const now = new Date().toISOString();
  // Only write fx_rate when there is one, so same-currency repayments keep
  // working even before migration 0025 is applied.
  const ratePatch = input.fxRate != null ? { fx_rate: input.fxRate } : {};
  const notes = enc(`Refund for: ${dec(claim.description)}`);

  const inflow = input.existingId
    ? await linkExistingRepayment(input.existingId, input.claimId, userId, ratePatch, notes, now)
    : await insertRepayment(input, claim, userId, ratePatch, notes, now);

  const updated = input.settle
    ? await updateOwned("transactions", input.claimId, {
        reimburse_settled: true,
        reimburse_settled_at: now,
      })
    : null;

  revalidateTxnViews();
  return {
    updated: updated ? transactionToUi(updated) : null,
    inflow: transactionToUi(inflow),
  };
}

async function insertRepayment(
  input: RepaymentInput,
  claim: TransactionRow,
  userId: string,
  ratePatch: { fx_rate?: number },
  notes: string | null,
  now: string
): Promise<TransactionRow> {
  const person = dec(claim.reimburse_person);
  const inflow: TransactionRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    account_id: input.accountId,
    category_id: null,
    date: input.date,
    description: enc(`Repayment${person ? ` from ${person}` : ""}`)!,
    amount: Math.abs(input.amount),
    currency: input.currency,
    status: "posted",
    source: "manual",
    external_id: null,
    notes,
    ...noReimburse,
    is_reimbursement: true,
    settles_id: input.claimId,
    ...ratePatch,
    created_at: now,
    updated_at: now,
  };
  await db.insert("transactions", inflow);
  return inflow;
}

/** Turn an inflow the user already recorded into the repayment for a claim. */
async function linkExistingRepayment(
  existingId: string,
  claimId: string,
  userId: string,
  ratePatch: { fx_rate?: number },
  notes: string | null,
  now: string
): Promise<TransactionRow> {
  const existing = await db.findById("transactions", existingId);
  if (
    !existing ||
    existing.user_id !== userId ||
    existing.amount <= 0 ||
    existing.is_transfer ||
    existing.invoice_id ||
    (existing.settles_id && existing.settles_id !== claimId)
  )
    throw new Error("That payment can't be linked to this reimbursement.");
  const linked = await updateOwned("transactions", existingId, {
    is_reimbursement: true,
    settles_id: claimId,
    ...ratePatch,
    notes: existing.notes ?? notes,
    updated_at: now,
  });
  if (!linked) throw new Error("Couldn't link that payment.");
  return linked;
}

/**
 * Reduce a holding by moving money OUT of it (selling/withdrawing part of an
 * asset). Everything scales by the same fraction so the asset stays internally
 * consistent: `value`, `quantity`, `cost_basis` and every purchase lot shrink
 * proportionally. That matters because market-priced holdings are re-valued from
 * quantity × live price (crypto) or from their lots (gold) on the next refresh —
 * shrinking only `value` would be silently undone. You can't withdraw more than
 * the holding is worth (the amount is clamped). Returns the updated asset.
 */
async function reduceAssetHolding(
  asset: AssetRow,
  amountInAssetCurrency: number,
  now: string
): Promise<Asset | null> {
  const { remaining, keep } = partialSale(asset.value, Math.abs(amountInAssetCurrency));

  const lots = await db.selectWhere("asset_lots", { asset_id: asset.id });
  for (const l of lots) {
    await updateOwned("asset_lots", l.id, {
      quantity: l.quantity * keep,
      gold_cost: Math.round(l.gold_cost * keep),
      commission: Math.round(l.commission * keep),
      tax: Math.round(l.tax * keep),
      cost_basis: Math.round(l.cost_basis * keep),
      updated_at: now,
    });
  }

  const patch: Partial<AssetRow> = { value: remaining, updated_at: now };
  if (asset.quantity != null) patch.quantity = asset.quantity * keep;
  if (asset.cost_basis != null) patch.cost_basis = Math.round(asset.cost_basis * keep);
  const updated = await updateOwned("assets", asset.id, patch);
  return updated ? assetToUi(updated) : null;
}

/**
 * Move money between holdings. The source and destination can each be an account
 * or an asset. Both account legs are flagged is_transfer so they're excluded
 * from income/expense — only balances (and net worth) move. An asset destination
 * has its value bumped up; an asset source is partially sold down (see
 * {@link reduceAssetHolding}).
 */
export async function recordTransfer(
  raw: TransferInput
): Promise<{
  source: Transaction | null;
  dest: Transaction | null;
  asset: Asset | null;
  fromAsset: Asset | null;
}> {
  const input = v.transferInput.parse(raw) as TransferInput;
  const userId = await getUserId();
  const now = new Date().toISOString();

  // Same key sent again → this transfer was already recorded; do nothing.
  const outExt = idemExternalId(input.idempotencyKey, ":out");
  const inExt = idemExternalId(input.idempotencyKey, ":in");
  if ((await findByExternalId(outExt)) || (await findByExternalId(inExt)))
    return { source: null, dest: null, asset: null, fromAsset: null };

  const leg = (
    accountId: string,
    amount: number,
    currency: string,
    desc: string,
    externalId: string | null
  ): TransactionRow => ({
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    account_id: accountId,
    category_id: null,
    date: input.date,
    description: enc(desc)!,
    amount,
    currency,
    status: "posted",
    source: "manual",
    external_id: externalId,
    notes: input.note ? enc(input.note) : null,
    ...noReimburse,
    is_transfer: true,
    created_at: now,
    updated_at: now,
  });

  // Resolve both ends up front so each leg's description can name the other.
  const fromAccount =
    input.fromKind === "account" ? await db.findById("accounts", input.fromId) : null;
  const fromAssetRow =
    input.fromKind === "asset" ? await db.findById("assets", input.fromId) : null;
  const toAccount =
    input.toKind === "account" ? await db.findById("accounts", input.toId) : null;
  const toAssetRow =
    input.toKind === "asset" ? await db.findById("assets", input.toId) : null;
  if (toAssetRow && isLotPriced(toAssetRow.type))
    throw new Error("Record gold/crypto buys as a purchase with “Paid from”, not a transfer.");

  const fromCur = (fromAccount?.currency ?? fromAssetRow?.currency) ?? "USD";
  const fromName = dec(fromAccount?.name ?? fromAssetRow?.name) ?? input.fromKind;
  const destLabel = dec(toAccount?.name ?? toAssetRow?.name) ?? input.toKind;

  // ── OUT side (source) ──
  let source: Transaction | null = null;
  let fromAsset: Asset | null = null;
  if (input.fromKind === "account") {
    const sourceRow = leg(
      input.fromId,
      -Math.abs(input.amount),
      fromCur,
      `Transfer to ${destLabel}`,
      outExt
    );
    await db.insert("transactions", sourceRow);
    source = transactionToUi(sourceRow);
  } else if (fromAssetRow) {
    fromAsset = await reduceAssetHolding(fromAssetRow, input.amount, now);
  }

  // ── IN side (destination) ──
  let dest: Transaction | null = null;
  let assetUi: Asset | null = null;
  if (input.toKind === "account") {
    const destRow = leg(
      input.toId,
      Math.abs(input.toAmount),
      toAccount?.currency ?? fromCur,
      `Transfer from ${fromName}`,
      inExt
    );
    await db.insert("transactions", destRow);
    dest = transactionToUi(destRow);
  } else if (toAssetRow) {
    const updated = await updateOwned("assets", input.toId, {
      value: toAssetRow.value + Math.abs(input.toAmount),
      updated_at: now,
    });
    assetUi = updated ? assetToUi(updated) : null;
  }

  revalidateTxnViews();
  revalidatePath("/assets");
  return { source, dest, asset: assetUi, fromAsset };
}

/**
 * Reconcile an account to a real-world balance by posting a one-line balance
 * adjustment (the delta). Flagged is_transfer so it's excluded from income/
 * expense — it only moves the account's balance.
 */
export async function adjustBalance(
  accountId: string,
  delta: number
): Promise<Transaction | null> {
  v.idInput.parse(accountId);
  if (!Number.isFinite(delta)) throw new Error("Invalid adjustment amount");
  delta = Math.trunc(delta);
  if (delta === 0) return null;
  const userId = await getUserId();
  const account = await db.findById("accounts", accountId);
  const now = new Date().toISOString();
  const row: TransactionRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    account_id: accountId,
    category_id: null,
    date: now.slice(0, 10),
    description: enc("Balance adjustment")!,
    amount: delta,
    currency: account?.currency ?? "USD",
    status: "posted",
    source: "manual",
    external_id: null,
    notes: null,
    ...noReimburse,
    is_transfer: true,
    created_at: now,
    updated_at: now,
  };
  await db.insert("transactions", row);
  revalidateTxnViews();
  revalidatePath("/accounts");
  return transactionToUi(row);
}

export async function deleteTransaction(id: string): Promise<void> {
  v.idInput.parse(id);
  const existing = await db.selectWhere("transaction_lines", { transaction_id: id });
  for (const l of existing) await db.remove("transaction_lines", l.id);
  await removeOwned("transactions", id);
  revalidateTxnViews();
}

export type ImportRow = {
  date: string; // ISO yyyy-mm-dd
  description: string;
  amount: number; // signed minor units in the account's currency
};

/**
 * Bulk-import parsed bank-statement rows into one account. Dedupes against
 * previously imported rows via a deterministic external_id so re-uploading the
 * same statement is safe. Returns { inserted, skipped }.
 */
export async function importTransactions(
  accountId: string,
  defaultCategoryId: string | null,
  rawRows: ImportRow[]
): Promise<{ created: Transaction[]; skipped: number }> {
  v.idInput.parse(accountId);
  if (defaultCategoryId) v.idInput.parse(defaultCategoryId);
  const rows = v.importRows.parse(rawRows) as ImportRow[];
  const userId = await getUserId();
  const account = await db.findById("accounts", accountId);
  const currency = account?.currency ?? "USD";
  const now = new Date().toISOString();

  const existing = await db.selectAll("transactions");
  const seen = new Set(
    existing.map((e) => e.external_id).filter((x): x is string => Boolean(x))
  );

  const created: Transaction[] = [];
  let skipped = 0;

  for (const r of rows) {
    // Hashed so the dedupe key never stores the plaintext description.
    const ext = hashToken(`${accountId}:${r.date}:${r.amount}:${r.description}`);
    if (seen.has(ext)) {
      skipped++;
      continue;
    }
    seen.add(ext);
    const row: TransactionRow = {
      id: randomUUID(),
      user_id: userId,
      org_id: null,
      account_id: accountId,
      category_id: defaultCategoryId || null,
      date: r.date,
      description: enc(r.description || "Imported transaction")!,
      amount: r.amount,
      currency,
      status: "posted",
      source: "import",
      external_id: ext,
      notes: null,
      ...noReimburse,
      created_at: now,
      updated_at: now,
    };
    await db.insert("transactions", row);
    created.push(transactionToUi(row));
  }

  revalidateTxnViews();
  return { created, skipped };
}

function revalidateTxnViews() {
  revalidatePath("/");
  revalidatePath("/transactions");
  revalidatePath("/ledger");
  revalidatePath("/reports");
  revalidatePath("/budgets");
  revalidatePath("/events");
}

// ── Settings: display (base) currency + FX rates ────────────────────────────
export type AppSettings = {
  baseCurrency: string;
  rates: Record<string, number>;
  /** Preferred account, pre-selected when adding a transaction. */
  defaultAccountId?: string | null;
  /** Saved default for which sections/columns new invoices show. */
  invoicePrefs?: Partial<InvoiceFieldPrefs>;
};

/** Default the display currency to whichever currency the user uses most. */
async function defaultBaseCurrency(): Promise<string> {
  const txns = await db.selectAll("transactions");
  const byCount = new Map<string, number>();
  for (const t of txns) byCount.set(t.currency, (byCount.get(t.currency) ?? 0) + 1);
  if (byCount.size)
    return [...byCount.entries()].sort((a, b) => b[1] - a[1])[0][0];

  const accts = await db.selectAll("accounts");
  const aCount = new Map<string, number>();
  for (const a of accts) if (!a.is_group) aCount.set(a.currency, (aCount.get(a.currency) ?? 0) + 1);
  if (aCount.size)
    return [...aCount.entries()].sort((a, b) => b[1] - a[1])[0][0];

  return DEFAULT_BASE_CURRENCY;
}

// ── Feedback ────────────────────────────────────────────────────────────────
function feedbackToUi(r: FeedbackRow): Feedback {
  return {
    id: r.id,
    message: r.message, // stored plain so the owner can read it in the dashboard
    rating: r.rating ?? null,
    page: r.page ?? null,
    createdAt: r.created_at,
  };
}

export async function listFeedback(): Promise<Feedback[]> {
  const rows = await db.selectAll("feedback");
  return rows
    .map(feedbackToUi)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function submitFeedback(raw: NewFeedbackInput): Promise<Feedback> {
  const input = v.feedbackInput.parse(raw) as NewFeedbackInput;
  const userId = await getUserId();
  const row: FeedbackRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    rating: input.rating ?? null,
    message: input.message,
    page: input.page ?? null,
    created_at: new Date().toISOString(),
  };
  await db.insert("feedback", row);
  return feedbackToUi(row);
}

export async function updateFeedback(
  id: string,
  raw: NewFeedbackInput
): Promise<Feedback | null> {
  const input = v.feedbackInput.parse(raw) as NewFeedbackInput;
  v.idInput.parse(id);
  const updated = await updateOwned("feedback", id, {
    message: input.message,
    rating: input.rating ?? null,
  });
  return updated ? feedbackToUi(updated) : null;
}

export async function deleteFeedback(id: string): Promise<void> {
  v.idInput.parse(id);
  await removeOwned("feedback", id);
}

/**
 * Live gold + silver spot (per-gram, USD) for the Zakat nisab thresholds.
 * Either may be null if its feed is unreachable — the calculator then falls back
 * to a manual nisab. Cached ~12h like the other metal quotes.
 */
export async function getZakatMetals(): Promise<{
  goldGramUsd: number | null;
  silverGramUsd: number | null;
  at: string | null;
}> {
  const [gold, silver] = await Promise.all([getUsdGoldQuote(), getUsdSilverQuote()]);
  return {
    goldGramUsd: gold?.gram24k ?? null,
    silverGramUsd: silver?.gram24k ?? null,
    at: gold?.at ?? silver?.at ?? null,
  };
}

/**
 * Persist the browser's IANA timezone so the snapshot cron can take each user's
 * net-worth snapshot at their own local end-of-day. Cheap no-op in local mode
 * (single user) and when the value is unchanged. The user_settings row always
 * exists (created by an auth trigger), so a plain update suffices.
 */
export async function saveUserTimezone(tz: string): Promise<void> {
  if (!SUPABASE_CONFIGURED) return;
  if (typeof tz !== "string" || tz.length < 1 || tz.length > 64) return;
  const userId = await getUserId();
  const supabase = await createClient();
  await supabase
    .from("user_settings")
    .update({ timezone: tz, updated_at: new Date().toISOString() })
    .eq("user_id", userId);
}

export async function getSettings(): Promise<AppSettings> {
  // Live rates (cached ~12h) drive conversions; a stored override is a fallback
  // under them, and the built-in defaults sit under that.
  const live = await getFxRatesUsd();
  if (!SUPABASE_CONFIGURED) {
    const saved = await db.readSettings<Partial<AppSettings>>();
    const rates = { ...DEFAULT_RATES, ...(saved?.rates ?? {}), ...live };
    const baseCurrency = saved?.baseCurrency || (await defaultBaseCurrency());
    return {
      baseCurrency,
      rates,
      defaultAccountId: saved?.defaultAccountId ?? null,
      invoicePrefs: normalizeInvoicePrefs(saved?.invoicePrefs ?? null),
    };
  }
  // Per-workspace config lives on the active workspace (organizations) row.
  const supabase = await createClient();
  const wsId = await getActiveWorkspaceId();
  const { data } = await supabase
    .from("organizations")
    .select("*")
    .eq("id", wsId)
    .maybeSingle();
  const saved = data as OrganizationRow | null;
  const rates = { ...DEFAULT_RATES, ...(saved?.rates ?? {}), ...live };
  const baseCurrency = saved?.base_currency || (await defaultBaseCurrency());
  return {
    baseCurrency,
    rates,
    defaultAccountId: saved?.default_account_id ?? null,
    invoicePrefs: normalizeInvoicePrefs(saved?.invoice_prefs ?? null),
  };
}

/** Force a fresh pull of live FX rates (for the settings "Refresh rates" button). */
export async function refreshRates(): Promise<Record<string, number>> {
  const live = await getFxRatesUsd(true);
  return { ...DEFAULT_RATES, ...live };
}

export async function updateSettings(raw: AppSettings): Promise<AppSettings> {
  const s = v.settingsInput.parse(raw) as AppSettings;
  if (!SUPABASE_CONFIGURED) {
    await db.writeSettings(s);
    revalidatePath("/");
    revalidatePath("/transactions");
    revalidatePath("/reports");
    revalidatePath("/budgets");
    revalidatePath("/accounts");
    revalidatePath("/ledger");
    revalidatePath("/settings");
    return s;
  }
  // Currency/rates/default-account/invoice-prefs are per-workspace → write the
  // active workspace (organizations) row, scoped to the owner as defense in depth.
  const userId = await getUserId();
  const wsId = await getActiveWorkspaceId();
  const supabase = await createClient();
  await supabase
    .from("organizations")
    .update({
      base_currency: s.baseCurrency,
      rates: s.rates,
      default_account_id: s.defaultAccountId ?? null,
      // Only touch invoice_prefs when this call carries it, so a currency save
      // doesn't wipe the saved invoice default.
      ...(s.invoicePrefs !== undefined ? { invoice_prefs: s.invoicePrefs } : {}),
    })
    .eq("id", wsId)
    .eq("user_id", userId);
  revalidatePath("/");
  revalidatePath("/transactions");
  revalidatePath("/reports");
  revalidatePath("/budgets");
  revalidatePath("/accounts");
  revalidatePath("/ledger");
  revalidatePath("/settings");
  return s;
}

// ── Workspaces ──────────────────────────────────────────────────────────────

/** Starter categories seeded into every new workspace (mirrors the signup trigger). */
const STARTER_CATEGORIES: ReadonlyArray<{
  name: string;
  kind: CategoryRow["kind"];
  color: string;
}> = [
  { name: "Income", kind: "income", color: "var(--income)" },
  { name: "Housing", kind: "expense", color: "oklch(0.55 0.11 250)" },
  { name: "Groceries", kind: "expense", color: "oklch(0.62 0.12 150)" },
  { name: "Dining", kind: "expense", color: "oklch(0.66 0.14 50)" },
  { name: "Transport", kind: "expense", color: "oklch(0.6 0.11 280)" },
  { name: "Subscriptions", kind: "expense", color: "oklch(0.6 0.13 330)" },
  { name: "Shopping", kind: "expense", color: "oklch(0.68 0.13 90)" },
  { name: "Health", kind: "expense", color: "oklch(0.64 0.1 200)" },
  { name: "Utilities", kind: "expense", color: "oklch(0.58 0.06 70)" },
];

async function seedStarterCategories(userId: string, orgId: string): Promise<void> {
  const now = new Date().toISOString();
  for (const c of STARTER_CATEGORIES) {
    await db.insert("categories", {
      id: randomUUID(),
      user_id: userId,
      org_id: orgId, // explicit — the new workspace isn't active yet
      name: c.name,
      kind: c.kind,
      color: c.color,
      parent_id: null,
      created_at: now,
    } as CategoryRow);
  }
}

/** Every workspace the user owns, oldest first. */
export async function listWorkspaces(): Promise<Workspace[]> {
  if (!SUPABASE_CONFIGURED) return [{ id: DEMO_WORKSPACE_ID, name: "Personal" }];
  const rows = (await db.selectAll("organizations")) as OrganizationRow[];
  return rows
    .slice()
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((o) => ({ id: o.id, name: o.name }));
}

/** The active workspace id for the current user. */
export async function getActiveWorkspace(): Promise<string> {
  return getActiveWorkspaceId();
}

/** Set the active workspace (verifying ownership first). */
export async function switchWorkspace(id: string): Promise<void> {
  if (!SUPABASE_CONFIGURED) return;
  const userId = await getUserId();
  const supabase = await createClient();
  const { data: owned } = await supabase
    .from("organizations")
    .select("id")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();
  if (!owned) throw new Error("Workspace not found");
  await supabase
    .from("user_settings")
    .update({ active_workspace_id: id })
    .eq("user_id", userId);
  revalidatePath("/", "layout");
}

/** Create a new (empty) workspace, seed starter categories, and switch into it. */
export async function createWorkspace(rawName: string): Promise<Workspace | null> {
  if (!SUPABASE_CONFIGURED) return null;
  const name = rawName.trim().slice(0, 60) || "Untitled";
  const userId = await getUserId();
  const current = await getSettings(); // inherit the current display currency
  const org = (await db.insert("organizations", {
    id: randomUUID(),
    user_id: userId,
    name,
    plan: "business",
    base_currency: current.baseCurrency,
    rates: {},
    default_account_id: null,
    invoice_prefs: null,
    created_at: new Date().toISOString(),
  } as OrganizationRow)) as OrganizationRow;
  await seedStarterCategories(userId, org.id);
  await switchWorkspace(org.id);
  return { id: org.id, name: org.name };
}

/** Rename a workspace the user owns. */
export async function renameWorkspace(id: string, rawName: string): Promise<void> {
  if (!SUPABASE_CONFIGURED) return;
  const name = rawName.trim().slice(0, 60);
  if (!name) return;
  const userId = await getUserId();
  const supabase = await createClient();
  await supabase
    .from("organizations")
    .update({ name })
    .eq("id", id)
    .eq("user_id", userId);
  revalidatePath("/", "layout");
}

/**
 * Delete a workspace and all its data (DB cascade). Refuses the user's last
 * workspace; if the active one is deleted, moves the user to another first.
 */
export async function deleteWorkspace(id: string): Promise<void> {
  if (!SUPABASE_CONFIGURED) return;
  const userId = await getUserId();
  const supabase = await createClient();
  const { data: all } = await supabase
    .from("organizations")
    .select("id")
    .eq("user_id", userId);
  const owned = (all ?? []).map((o) => o.id as string);
  if (!owned.includes(id)) throw new Error("Workspace not found");
  if (owned.length <= 1) throw new Error("You must keep at least one workspace.");

  if ((await getActiveWorkspaceId()) === id) {
    const next = owned.find((o) => o !== id)!;
    await supabase
      .from("user_settings")
      .update({ active_workspace_id: next })
      .eq("user_id", userId);
  }
  await supabase.from("organizations").delete().eq("id", id).eq("user_id", userId);
  revalidatePath("/", "layout");
}

// ── Account & data (danger zone) ──────────────────────────────────────────────

/** Wipe ALL of the user's financial data, then hand back a fresh empty workspace. */
export async function deleteAllData(): Promise<void> {
  if (!SUPABASE_CONFIGURED) return;
  const userId = await getUserId();
  const supabase = await createClient();
  // Deleting the user's workspaces cascades every scoped table (accounts,
  // transactions, assets, invoices, snapshots, …).
  await supabase.from("organizations").delete().eq("user_id", userId);
  // Fresh start: a new empty "Personal" workspace with starter categories.
  const { data: org } = await supabase
    .from("organizations")
    .insert({ user_id: userId, name: "Personal", base_currency: "USD" })
    .select("id")
    .single();
  if (org?.id) {
    await seedStarterCategories(userId, org.id as string);
    await supabase
      .from("user_settings")
      .update({ active_workspace_id: org.id })
      .eq("user_id", userId);
  }
  revalidatePath("/", "layout");
}

/**
 * Permanently delete the user's account and all their data. Removes the auth
 * user via the service role, which cascades profile → workspaces → all data.
 * The caller should redirect to the landing page afterward (the session is dead).
 */
export async function deleteUserAccount(): Promise<void> {
  if (!SUPABASE_CONFIGURED) return;
  const userId = await getUserId();
  const admin = createAdminClient();
  if (!admin) throw new Error("Account deletion isn't available right now.");
  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) throw new Error(error.message);
}

// ── Budgets ─────────────────────────────────────────────────────────────────
function budgetToUi(r: BudgetRow): Budget {
  return { id: r.id, categoryId: r.category_id, amount: r.amount, period: r.period };
}

export async function listBudgets(): Promise<Budget[]> {
  const rows = await db.selectAll("budgets");
  return rows.map(budgetToUi);
}

/** Set the monthly budget for a category (base-currency minor units). 0 clears it. */
export async function setBudget(
  categoryId: string,
  amount: number
): Promise<Budget | null> {
  v.idInput.parse(categoryId);
  if (!Number.isFinite(amount)) throw new Error("Invalid budget amount");
  amount = Math.trunc(amount);
  const userId = await getUserId();
  const existing = (
    await db.selectWhere("budgets", { category_id: categoryId })
  )[0];

  if (amount <= 0) {
    if (existing) await removeOwned("budgets", existing.id);
    revalidatePath("/budgets");
    return null;
  }

  if (existing) {
    const updated = await updateOwned("budgets", existing.id, { amount });
    revalidatePath("/budgets");
    return updated ? budgetToUi(updated) : null;
  }

  const row: BudgetRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    category_id: categoryId,
    period: "monthly",
    amount,
    starts_on: new Date().toISOString().slice(0, 10),
    created_at: new Date().toISOString(),
  };
  await db.insert("budgets", row);
  revalidatePath("/budgets");
  return budgetToUi(row);
}

// ── Savings goals ────────────────────────────────────────────────────────────
function goalToUi(r: GoalRow): Goal {
  return {
    id: r.id,
    name: r.name,
    target: r.target_amount,
    saved: r.saved_amount,
    currency: r.currency,
    targetDate: r.target_date,
    tint: r.color ?? "var(--chart-1)",
  };
}

function revalidateGoalViews() {
  revalidatePath("/");
  revalidatePath("/goals");
}

export async function listGoals(): Promise<Goal[]> {
  const rows = await db.selectAll("goals");
  return rows.map(goalToUi);
}

export async function createGoal(raw: NewGoalInput): Promise<Goal> {
  const input = v.goalInput.parse(raw) as NewGoalInput;
  const userId = await getUserId();
  const now = new Date().toISOString();
  const row: GoalRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    name: input.name,
    target_amount: input.target,
    saved_amount: input.saved,
    currency: input.currency,
    target_date: input.targetDate,
    color: input.color,
    created_at: now,
    updated_at: now,
  };
  await db.insert("goals", row);
  revalidateGoalViews();
  return goalToUi(row);
}

export async function updateGoal(
  id: string,
  raw: NewGoalInput
): Promise<Goal | null> {
  const input = v.goalInput.parse(raw) as NewGoalInput;
  v.idInput.parse(id);
  const updated = await updateOwned("goals", id, {
    name: input.name,
    target_amount: input.target,
    saved_amount: input.saved,
    currency: input.currency,
    target_date: input.targetDate,
    color: input.color,
    updated_at: new Date().toISOString(),
  });
  revalidateGoalViews();
  return updated ? goalToUi(updated) : null;
}

/** Add (or remove, if negative) funds set aside toward a goal. */
export async function contributeGoal(
  id: string,
  delta: number
): Promise<Goal | null> {
  v.idInput.parse(id);
  v.goalContribution.parse(delta);
  const goal = await db.findById("goals", id);
  if (!goal) return null;
  const saved = Math.max(0, goal.saved_amount + Math.trunc(delta));
  const updated = await updateOwned("goals", id, {
    saved_amount: saved,
    updated_at: new Date().toISOString(),
  });
  revalidateGoalViews();
  return updated ? goalToUi(updated) : null;
}

export async function deleteGoal(id: string): Promise<void> {
  v.idInput.parse(id);
  await removeOwned("goals", id);
  revalidateGoalViews();
}

// ── Events (group expenses under a trip, wedding, …) ─────────────────────────
function eventToUi(r: EventRow): SpendEvent {
  return {
    id: r.id,
    name: dec(r.name) ?? "",
    startDate: r.start_date,
    endDate: r.end_date,
    budget: r.budget,
    currency: r.currency,
    tint: r.color ?? "var(--chart-1)",
    notes: dec(r.notes),
  };
}

function eventFields(input: NewEventInput) {
  return {
    name: enc(input.name)!,
    start_date: input.startDate,
    end_date: input.endDate,
    budget: input.budget,
    currency: input.currency,
    color: input.color,
    notes: enc(input.notes),
  };
}

/**
 * Resolve an event id the caller wants to link to, or null. Throws if it isn't
 * one of the user's events in this workspace — a foreign-key check alone would
 * let a transaction point at someone else's event.
 */
/**
 * Reject a foreign id the caller doesn't own. FK checks ignore RLS, so without
 * this a user could point their invoice at another user's client or payment
 * account (which the public invoice page would then display).
 */
async function assertOwned(
  table: "clients" | "payment_accounts" | "accounts",
  id: string | null | undefined,
  label: string
): Promise<void> {
  if (!id) return;
  const row = await db.findById(table, id);
  if (!row || row.user_id !== (await getUserId())) throw new Error(`${label} not found`);
}

async function assertInvoiceRefsOwned(input: NewInvoiceInput): Promise<void> {
  await Promise.all([
    assertOwned("clients", input.clientId, "Client"),
    assertOwned("payment_accounts", input.paymentAccountId, "Payment account"),
    assertOwned("accounts", input.accountId, "Account"),
  ]);
}

async function ownedEventId(id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const event = await db.findById("events", id);
  if (!event || event.user_id !== (await getUserId())) throw new Error("Event not found");
  return event.id;
}

/**
 * The event_id change for an edit, or nothing. Omitted = leave the link alone
 * (callers that don't know about events); unlinking an unlinked row writes
 * nothing, so plain edits keep working before migration 0024 runs.
 */
async function eventLinkPatch(
  txnId: string,
  eventId: string | null | undefined
): Promise<Pick<TransactionRow, "event_id"> | Record<string, never>> {
  if (eventId === undefined) return {};
  if (eventId) return { event_id: await ownedEventId(eventId) };
  const current = await db.findById("transactions", txnId);
  return current?.event_id ? { event_id: null } : {};
}

/** Postgres/PostgREST "no such table" — the events migration hasn't run yet. */
function isMissingTable(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === "42P01" || code === "PGRST205";
}

export async function listEvents(): Promise<SpendEvent[]> {
  try {
    const rows = await db.selectAll("events");
    return rows.map(eventToUi);
  } catch (err) {
    // Don't take the whole app down before 0024_events.sql is applied.
    if (isMissingTable(err)) return [];
    throw err;
  }
}

export async function createEvent(raw: NewEventInput): Promise<SpendEvent> {
  const input = v.eventInput.parse(raw) as NewEventInput;
  const now = new Date().toISOString();
  const row: EventRow = {
    id: randomUUID(),
    user_id: await getUserId(),
    org_id: null,
    ...eventFields(input),
    created_at: now,
    updated_at: now,
  };
  await db.insert("events", row);
  revalidatePath("/events");
  return eventToUi(row);
}

export async function updateEvent(
  id: string,
  raw: NewEventInput
): Promise<SpendEvent | null> {
  const input = v.eventInput.parse(raw) as NewEventInput;
  v.idInput.parse(id);
  const updated = await updateOwned("events", id, {
    ...eventFields(input),
    updated_at: new Date().toISOString(),
  });
  revalidatePath("/events");
  return updated ? eventToUi(updated) : null;
}

/**
 * Delete an event. Its transactions are detached, never deleted — they keep
 * their amounts, categories and accounts. Returns the detached ids.
 */
export async function deleteEvent(id: string): Promise<string[]> {
  v.idInput.parse(id);
  const linked = await db.selectWhere("transactions", { event_id: id });
  const now = new Date().toISOString();
  // The DB would null these on delete, but the local file store has no FKs.
  for (const t of linked) await updateOwned("transactions", t.id, { event_id: null, updated_at: now });
  await removeOwned("events", id);
  revalidatePath("/events");
  revalidateTxnViews();
  return linked.map((t) => t.id);
}

/** Attach transactions to an event, or detach them (eventId null). */
export async function assignEvent(
  transactionIds: string[],
  eventId: string | null
): Promise<string[]> {
  const input = v.eventAssignment.parse({ transactionIds, eventId });
  const target = await ownedEventId(input.eventId);
  const now = new Date().toISOString();
  const changed: string[] = [];
  for (const id of new Set(input.transactionIds)) {
    const updated = await updateOwned("transactions", id, { event_id: target, updated_at: now });
    if (updated) changed.push(updated.id);
  }
  revalidateTxnViews();
  return changed;
}

// ── Recurring rules + bill reminders ─────────────────────────────────────────
function recurringToUi(r: RecurringRow): RecurringRule {
  return {
    id: r.id,
    accountId: r.account_id,
    categoryId: r.category_id ?? "",
    merchant: dec(r.description) ?? "",
    amount: r.amount,
    currency: r.currency,
    cadence: r.cadence,
    nextDate: r.next_date,
    autoPost: r.auto_post,
    lastPosted: r.last_posted,
    active: r.is_active,
  };
}

/** Advance an ISO date by one cadence period (parsed in UTC to avoid drift). */
function advanceDate(iso: string, cadence: RecurringRow["cadence"]): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (cadence === "weekly") d.setUTCDate(d.getUTCDate() + 7);
  else if (cadence === "monthly") d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

function recurringTxnRow(
  rule: RecurringRow,
  date: string,
  userId: string
): TransactionRow {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    account_id: rule.account_id,
    category_id: rule.category_id,
    date,
    description: rule.description, // already encrypted on the rule
    amount: rule.amount,
    currency: rule.currency,
    status: "posted",
    source: "recurring",
    external_id: null,
    notes: null,
    ...noReimburse,
    created_at: now,
    updated_at: now,
  };
}

function revalidateRecurringViews() {
  revalidatePath("/");
  revalidatePath("/recurring");
}

export async function listRecurring(): Promise<RecurringRule[]> {
  const rows = await db.selectAll("recurring_rules");
  return rows.map(recurringToUi);
}

export async function createRecurring(
  raw: NewRecurringInput
): Promise<RecurringRule> {
  const input = v.recurringInput.parse(raw) as NewRecurringInput;
  const userId = await getUserId();
  const now = new Date().toISOString();
  const row: RecurringRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    account_id: input.accountId,
    category_id: input.categoryId || null,
    description: enc(input.merchant)!,
    amount: input.amount,
    currency: input.currency,
    cadence: input.cadence,
    next_date: input.nextDate,
    auto_post: input.autoPost,
    last_posted: null,
    is_active: true,
    created_at: now,
    updated_at: now,
  };
  await db.insert("recurring_rules", row);
  revalidateRecurringViews();
  return recurringToUi(row);
}

export async function updateRecurring(
  id: string,
  raw: NewRecurringInput
): Promise<RecurringRule | null> {
  const input = v.recurringInput.parse(raw) as NewRecurringInput;
  v.idInput.parse(id);
  const updated = await updateOwned("recurring_rules", id, {
    account_id: input.accountId,
    category_id: input.categoryId || null,
    description: enc(input.merchant)!,
    amount: input.amount,
    currency: input.currency,
    cadence: input.cadence,
    next_date: input.nextDate,
    auto_post: input.autoPost,
    updated_at: new Date().toISOString(),
  });
  revalidateRecurringViews();
  return updated ? recurringToUi(updated) : null;
}

export async function deleteRecurring(id: string): Promise<void> {
  v.idInput.parse(id);
  await removeOwned("recurring_rules", id);
  revalidateRecurringViews();
}

/** Post a single occurrence of a rule now and advance it one period. */
export async function postRecurring(
  id: string
): Promise<{ transaction: Transaction | null; rule: RecurringRule | null }> {
  v.idInput.parse(id);
  const userId = await getUserId();
  const rule = await db.findById("recurring_rules", id);
  if (!rule) return { transaction: null, rule: null };
  const occurrence = rule.next_date;
  const txn = recurringTxnRow(rule, occurrence, userId);
  await db.insert("transactions", txn);
  const updated = await updateOwned("recurring_rules", id, {
    next_date: advanceDate(occurrence, rule.cadence),
    last_posted: occurrence,
    updated_at: new Date().toISOString(),
  });
  revalidateTxnViews();
  revalidateRecurringViews();
  return {
    transaction: transactionToUi(txn),
    rule: updated ? recurringToUi(updated) : null,
  };
}

/**
 * Catch up every auto-post rule whose next date has passed: create one
 * transaction per missed occurrence (capped) and advance the rule. Called on
 * app mount. Manual (remind-only) rules are left for the user to post.
 */
export async function runDueRecurring(): Promise<{
  transactions: Transaction[];
  rules: RecurringRule[];
}> {
  const userId = await getUserId();
  const today = new Date().toISOString().slice(0, 10);
  const rules = await db.selectAll("recurring_rules");
  const created: Transaction[] = [];
  const touched: RecurringRule[] = [];

  for (const rule of rules) {
    if (!rule.is_active || !rule.auto_post || rule.next_date > today) continue;
    let cursor = rule.next_date;
    let last = rule.last_posted;
    let guard = 0;
    while (cursor <= today && guard < 36) {
      const txn = recurringTxnRow(rule, cursor, userId);
      await db.insert("transactions", txn);
      created.push(transactionToUi(txn));
      last = cursor;
      cursor = advanceDate(cursor, rule.cadence);
      guard++;
    }
    const updated = await updateOwned("recurring_rules", rule.id, {
      next_date: cursor,
      last_posted: last,
      updated_at: new Date().toISOString(),
    });
    if (updated) touched.push(recurringToUi(updated));
  }

  if (created.length) {
    revalidateTxnViews();
    revalidateRecurringViews();
  }
  return { transactions: created, rules: touched };
}

// ═══════════════════════════════════════════════════════════════════════════
// Invoicing (business tier)
//
// Invoices are documents; the transactions table stays the single ledger. A
// paid invoice counts as income by posting an ordinary positive `transactions`
// row (invoice_id set, none of the not-income flags) — so the existing income /
// cashflow / net-worth engine picks it up unchanged. Totals are always
// recomputed server-side from the lines; the client total is never trusted.
// ═══════════════════════════════════════════════════════════════════════════

/** Today as yyyy-mm-dd (server clock) — used to derive `overdue`. */
function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function revalidateInvoiceViews() {
  revalidatePath("/");
  revalidatePath("/invoices");
  revalidatePath("/clients");
}

/** Next issued invoice number for this user (INV-%04d), skipping drafts. */
async function nextInvoiceNumber(): Promise<string> {
  const rows = (await db.selectAll("invoices")) as InvoiceRow[];
  return nextIssuedNumber(rows.map((r) => r.number));
}

/** Reject a custom number another of the user's invoices already uses. */
async function assertNumberFree(number: string, exceptId: string | null): Promise<void> {
  const rows = (await db.selectAll("invoices")) as InvoiceRow[];
  const taken = rows.some(
    (r) => r.id !== exceptId && r.number.trim().toLowerCase() === number.toLowerCase()
  );
  if (taken) throw new Error(`Invoice number “${number}” is already used`);
}

/** An invoice leaving draft (sent or paid) gets its real number now, unless it
 *  already has one (custom, or issued on an earlier send). */
async function issuedNumberFor(row: InvoiceRow): Promise<string> {
  return isDraftNumber(row.number) ? nextInvoiceNumber() : row.number;
}

/**
 * Enforce the invoice's field prefs on its lines: when the Quantity column is
 * off, treat every line as a flat amount (qty = 1); when the Tax column is off,
 * strip per-line tax. Keeps totals honest with what the document renders.
 */
function applyPrefsToLines(
  lines: NewInvoiceInput["lines"],
  prefs: InvoiceFieldPrefs
): NewInvoiceInput["lines"] {
  return lines.map((l) => ({
    ...l,
    quantity: prefs.quantity ? l.quantity : 1,
    taxRate: prefs.tax ? (l.taxRate ?? null) : null,
  }));
}

/** Build persist-ready invoice_line rows (descriptions encrypted). */
function buildInvoiceLines(
  invoiceId: string,
  lines: NewInvoiceInput["lines"],
  now: string
): InvoiceLineRow[] {
  return lines.map((l, i) => ({
    id: randomUUID(),
    invoice_id: invoiceId,
    description: enc(l.description)!,
    quantity: l.quantity,
    unit_price: l.unitPrice,
    amount: lineAmount(l),
    tax_rate: l.taxRate ?? null,
    sort_order: i,
    created_at: now,
  }));
}

// ── Clients ──────────────────────────────────────────────────────────────────

export async function listClients(): Promise<Client[]> {
  const rows = (await db.selectAll("clients")) as ClientRow[];
  return rows.map(clientToUi);
}

// Named `addClient` (not `createClient`) to avoid colliding with the Supabase
// `createClient` factory imported above.
export async function addClient(raw: NewClientInput): Promise<Client> {
  const input = v.clientInput.parse(raw) as NewClientInput;
  const userId = await getUserId();
  const now = new Date().toISOString();
  const row: ClientRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    name: enc(input.name)!,
    email: enc(input.email),
    phone: enc(input.phone),
    address: enc(input.address),
    tax_id: enc(input.taxId),
    currency: input.currency,
    notes: enc(input.notes),
    created_at: now,
    updated_at: now,
  };
  await db.insert("clients", row);
  revalidateInvoiceViews();
  return clientToUi(row);
}

export async function updateClient(
  id: string,
  raw: NewClientInput
): Promise<Client | null> {
  const input = v.clientInput.parse(raw) as NewClientInput;
  const updated = await updateOwned("clients", id, {
    name: enc(input.name)!,
    currency: input.currency,
    updated_at: new Date().toISOString(),
    // Optional PII preserved when left blank — an edit never wipes saved details.
    ...keepIfEmpty({
      email: enc(input.email),
      phone: enc(input.phone),
      address: enc(input.address),
      tax_id: enc(input.taxId),
      notes: enc(input.notes),
    }),
  });
  revalidateInvoiceViews();
  return updated ? clientToUi(updated) : null;
}

export async function deleteClient(id: string): Promise<boolean> {
  const ok = await removeOwned("clients", v.idInput.parse(id));
  revalidateInvoiceViews();
  return ok;
}

// ── Payment accounts (receiving bank details shown on invoices) ──────────────

export async function listPaymentAccounts(): Promise<PaymentAccount[]> {
  const rows = (await db.selectAll("payment_accounts")) as PaymentAccountRow[];
  return rows
    .map(paymentAccountToUi)
    .sort((a, b) =>
      a.isDefault === b.isDefault
        ? a.label.localeCompare(b.label)
        : a.isDefault
          ? -1
          : 1
    );
}

/** Ensure only one default per user by clearing the flag on the others. */
async function clearOtherDefaults(userId: string, exceptId: string) {
  const rows = (await db.selectAll("payment_accounts")) as PaymentAccountRow[];
  await Promise.all(
    rows
      .filter((r) => r.user_id === userId && r.is_default && r.id !== exceptId)
      .map((r) => updateOwned("payment_accounts", r.id, { is_default: false }))
  );
}

export async function addPaymentAccount(
  raw: NewPaymentAccountInput
): Promise<PaymentAccount> {
  const input = v.paymentAccountInput.parse(raw) as NewPaymentAccountInput;
  const userId = await getUserId();
  const now = new Date().toISOString();
  const row: PaymentAccountRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    label: input.label,
    account_name: enc(input.accountName)!,
    bank_name: input.bankName,
    account_number: enc(input.accountNumber),
    iban: enc(input.iban),
    swift: input.swift,
    branch_code: enc(input.branchCode),
    currency: input.currency,
    notes: enc(input.notes),
    is_default: input.isDefault,
    created_at: now,
    updated_at: now,
  };
  await db.insert("payment_accounts", row);
  if (input.isDefault) await clearOtherDefaults(userId, row.id);
  revalidateInvoiceViews();
  return paymentAccountToUi(row);
}

export async function updatePaymentAccount(
  id: string,
  raw: NewPaymentAccountInput
): Promise<PaymentAccount | null> {
  const input = v.paymentAccountInput.parse(raw) as NewPaymentAccountInput;
  const userId = await getUserId();
  const updated = await updateOwned("payment_accounts", id, {
    label: input.label,
    account_name: enc(input.accountName)!,
    currency: input.currency,
    is_default: input.isDefault,
    updated_at: new Date().toISOString(),
    // Optional bank details preserved when left blank.
    ...keepIfEmpty({
      bank_name: input.bankName,
      account_number: enc(input.accountNumber),
      iban: enc(input.iban),
      swift: input.swift,
      branch_code: enc(input.branchCode),
      notes: enc(input.notes),
    }),
  });
  if (input.isDefault) await clearOtherDefaults(userId, id);
  revalidateInvoiceViews();
  return updated ? paymentAccountToUi(updated) : null;
}

export async function deletePaymentAccount(id: string): Promise<boolean> {
  const ok = await removeOwned("payment_accounts", v.idInput.parse(id));
  revalidateInvoiceViews();
  return ok;
}

// ── Invoices ─────────────────────────────────────────────────────────────────

export async function listInvoices(): Promise<Invoice[]> {
  const rows = (await db.selectAll("invoices")) as InvoiceRow[];
  const today = todayIso();
  return rows
    .map((r) => invoiceToUi(r, today))
    .sort((a, b) => (a.issueDate < b.issueDate ? 1 : -1));
}

export async function getInvoice(id: string): Promise<Invoice | null> {
  const row = (await db.findById("invoices", v.idInput.parse(id))) as
    | InvoiceRow
    | null;
  if (!row) return null;
  const lineRows = (await db.selectWhere("invoice_lines", {
    invoice_id: row.id,
  })) as InvoiceLineRow[];
  const lines = lineRows
    .sort((a, b) => a.sort_order - b.sort_order)
    .map(invoiceLineToUi);
  let paymentAccount: PaymentAccount | null = null;
  if (row.payment_account_id) {
    const pa = (await db.findById(
      "payment_accounts",
      row.payment_account_id
    )) as PaymentAccountRow | null;
    if (pa) paymentAccount = paymentAccountToUi(pa);
  }
  return invoiceToUi(row, todayIso(), lines, paymentAccount);
}

export async function createInvoice(raw: NewInvoiceInput): Promise<Invoice> {
  const input = v.invoiceInput.parse(raw) as NewInvoiceInput;
  const userId = await getUserId();
  await assertInvoiceRefsOwned(input);
  const now = new Date().toISOString();
  const id = randomUUID();
  const prefs = normalizeInvoicePrefs(input.fieldPrefs);
  const lines = applyPrefsToLines(input.lines, prefs);
  const discount = prefs.discount ? (input.discountTotal ?? 0) : 0;
  const { subtotal, taxTotal, total } = invoiceTotals(lines, discount);
  const custom = input.number?.trim() || null;
  if (custom) await assertNumberFree(custom, null);
  const row: InvoiceRow = {
    id,
    user_id: userId,
    org_id: null,
    client_id: input.clientId,
    // Real numbers are issued on send; a draft holds a unique placeholder.
    number: custom ?? draftNumber(id),
    status: "draft",
    issue_date: input.issueDate,
    due_date: input.dueDate,
    currency: input.currency,
    subtotal,
    discount_total: discount,
    tax_total: taxTotal,
    total,
    amount_paid: 0,
    account_id: input.accountId ?? null,
    payment_account_id: input.paymentAccountId ?? null,
    notes: enc(input.notes ?? null),
    terms: enc(input.terms ?? null),
    public_token: null,
    field_prefs: prefs,
    sent_at: null,
    paid_at: null,
    created_at: now,
    updated_at: now,
  };
  await db.insert("invoices", row);
  for (const l of buildInvoiceLines(id, lines, now)) {
    await db.insert("invoice_lines", l);
  }
  revalidateInvoiceViews();
  return invoiceToUi(row, todayIso());
}

export async function updateInvoice(
  id: string,
  raw: NewInvoiceInput
): Promise<Invoice | null> {
  const input = v.invoiceInput.parse(raw) as NewInvoiceInput;
  const existing = (await db.findById("invoices", id)) as InvoiceRow | null;
  if (!existing) return null;
  // Only drafts are editable; sent/paid invoices are immutable documents.
  if (existing.status !== "draft") {
    throw new Error("Only draft invoices can be edited");
  }
  await assertInvoiceRefsOwned(input);
  const now = new Date().toISOString();
  const prefs = normalizeInvoicePrefs(input.fieldPrefs);
  const lines = applyPrefsToLines(input.lines, prefs);
  const discount = prefs.discount ? (input.discountTotal ?? 0) : 0;
  const { subtotal, taxTotal, total } = invoiceTotals(lines, discount);
  const custom = input.number?.trim() || null;
  if (custom && custom !== existing.number) await assertNumberFree(custom, id);
  const updated = await updateOwned("invoices", id, {
    ...(custom ? { number: custom } : {}),
    client_id: input.clientId,
    issue_date: input.issueDate,
    due_date: input.dueDate,
    currency: input.currency,
    subtotal,
    discount_total: discount,
    tax_total: taxTotal,
    total,
    account_id: input.accountId ?? null,
    payment_account_id: input.paymentAccountId ?? null,
    field_prefs: prefs,
    updated_at: now,
    ...keepIfEmpty({
      notes: enc(input.notes ?? null),
      terms: enc(input.terms ?? null),
    }),
  });
  // Replace the line items wholesale.
  const oldLines = (await db.selectWhere("invoice_lines", {
    invoice_id: id,
  })) as InvoiceLineRow[];
  for (const l of oldLines) await db.remove("invoice_lines", l.id);
  for (const l of buildInvoiceLines(id, lines, now)) {
    await db.insert("invoice_lines", l);
  }
  revalidateInvoiceViews();
  return updated ? invoiceToUi(updated, todayIso()) : null;
}

export async function deleteInvoice(id: string): Promise<boolean> {
  const existing = (await db.findById("invoices", id)) as InvoiceRow | null;
  if (existing && existing.status !== "draft") {
    throw new Error("Only draft invoices can be deleted; void instead");
  }
  const lines = (await db.selectWhere("invoice_lines", {
    invoice_id: id,
  })) as InvoiceLineRow[];
  for (const l of lines) await db.remove("invoice_lines", l.id);
  const ok = await removeOwned("invoices", id);
  revalidateInvoiceViews();
  return ok;
}

/**
 * Rename an invoice's number at any status (e.g. fix a typo after sending).
 * The share link and PDF pick it up immediately; payment memos that quote the
 * old number are rewritten so the books read consistently.
 */
export async function renameInvoice(id: string, rawNumber: string): Promise<Invoice | null> {
  const existing = (await db.findById("invoices", v.idInput.parse(id))) as InvoiceRow | null;
  if (!existing) return null;
  const cleaned = cleanInvoiceNumber(String(rawNumber ?? ""));
  if (!cleaned.ok) throw new Error(cleaned.error);
  const number = cleaned.value;
  if (number === existing.number) return invoiceToUi(existing, todayIso());
  await assertNumberFree(number, existing.id);

  const now = new Date().toISOString();
  const updated = await updateOwned("invoices", existing.id, { number, updated_at: now });

  const oldLabel = `Invoice ${existing.number} — payment`;
  const payments = (await db.selectWhere("transactions", {
    invoice_id: existing.id,
  })) as TransactionRow[];
  for (const t of payments) {
    if (dec(t.description) === oldLabel)
      await updateOwned("transactions", t.id, {
        description: enc(`Invoice ${number} — payment`)!,
        updated_at: now,
      });
  }

  revalidateInvoiceViews();
  if (payments.length) revalidateTxnViews();
  return updated ? invoiceToUi(updated, todayIso()) : null;
}

/** Mark a draft as sent: stamp sent_at and mint the public share/PDF token. */
export async function sendInvoice(id: string): Promise<Invoice | null> {
  await requirePro(); // Pro gate: building a draft is free; sending needs Pro.
  const now = new Date().toISOString();
  const existing = (await db.findById("invoices", v.idInput.parse(id))) as InvoiceRow | null;
  if (!existing) return null;
  const updated = await updateOwned("invoices", existing.id, {
    number: await issuedNumberFor(existing),
    status: "sent",
    sent_at: now,
    public_token: randomUUID().replace(/-/g, ""),
    updated_at: now,
  });
  revalidateInvoiceViews();
  return updated ? invoiceToUi(updated, todayIso()) : null;
}

/**
 * Move a sent invoice back to draft ("unsend"). Retracts the public share link
 * by clearing its token, so the shared URL stops resolving until it's sent
 * again (which mints a fresh token). Blocked once any payment exists.
 */
export async function unsendInvoice(id: string): Promise<Invoice | null> {
  const existing = (await db.findById("invoices", id)) as InvoiceRow | null;
  if (existing) {
    if (existing.amount_paid > 0)
      throw new Error("Can't unsend an invoice that has payments");
    if (existing.status !== "sent" && existing.status !== "viewed")
      throw new Error("Only a sent invoice can be moved back to draft");
  }
  const updated = await updateOwned("invoices", v.idInput.parse(id), {
    status: "draft",
    sent_at: null,
    public_token: null,
    updated_at: new Date().toISOString(),
  });
  revalidateInvoiceViews();
  return updated ? invoiceToUi(updated, todayIso()) : null;
}

export async function voidInvoice(id: string): Promise<Invoice | null> {
  const existing = (await db.findById("invoices", id)) as InvoiceRow | null;
  if (existing && existing.amount_paid > 0) {
    throw new Error("Cannot void an invoice with recorded payments");
  }
  const updated = await updateOwned("invoices", v.idInput.parse(id), {
    status: "void",
    updated_at: new Date().toISOString(),
  });
  revalidateInvoiceViews();
  return updated ? invoiceToUi(updated, todayIso()) : null;
}

/**
 * Record a (possibly partial) payment against an invoice. Mirrors
 * recordRepayment: posts a positive `transactions` inflow — but WITHOUT the
 * is_reimbursement flag, so it counts as real income — links it via invoice_id,
 * then advances the invoice's amount_paid/status.
 */
export async function markInvoicePaid(
  raw: InvoicePaymentInput
): Promise<{ invoice: Invoice | null; inflow: Transaction | null }> {
  const input = v.invoicePaymentInput.parse(raw) as InvoicePaymentInput;
  const userId = await getUserId();
  const invoice = (await db.findById("invoices", input.invoiceId)) as
    | InvoiceRow
    | null;
  if (!invoice) return { invoice: null, inflow: null };
  const now = new Date().toISOString();
  const issued = await issuedNumberFor(invoice);

  const inflow: TransactionRow = {
    id: randomUUID(),
    user_id: userId,
    org_id: null,
    account_id: input.accountId,
    category_id: null,
    date: input.date,
    description: enc(`Invoice ${issued} — payment`)!,
    amount: Math.abs(input.amount),
    currency: invoice.currency,
    status: "posted",
    source: "manual",
    external_id: null,
    notes: null,
    ...noReimburse,
    invoice_id: invoice.id,
    created_at: now,
    updated_at: now,
  };
  await db.insert("transactions", inflow);

  const amountPaid = invoice.amount_paid + Math.abs(input.amount);
  const fullyPaid = amountPaid >= invoice.total;
  const status: InvoiceStatus = fullyPaid ? "paid" : "partial";
  const updated = await updateOwned("invoices", invoice.id, {
    number: issued,
    amount_paid: amountPaid,
    status,
    paid_at: fullyPaid ? now : invoice.paid_at,
    updated_at: now,
  });

  revalidateInvoiceViews();
  revalidateTxnViews();
  return {
    invoice: updated ? invoiceToUi(updated, todayIso()) : null,
    inflow: transactionToUi(inflow),
  };
}
