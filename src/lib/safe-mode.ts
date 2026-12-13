/**
 * Safe mode — disguises sensitive spending (cigarettes) as a neutral "Personal"
 * label so the app can be shown to someone without revealing it. Only text
 * changes: amounts, categories ids and balances stay exact, so every total and
 * chart still adds up. Toggled per device (localStorage) like privacy mode, and
 * kept in sync across components via the `safemodechange` event.
 */
import type { Category, Transaction } from "@/lib/data";

export const SAFE_MODE_EVENT = "safemodechange";
export const SAFE_LABEL = "Personal";
const KEY = "safe-mode";

/** Category names that safe mode disguises. */
const HIDDEN_CATEGORY = /cigar/i;
/** Merchant text that gives it away even when filed under another category. */
const HIDDEN_MERCHANT = /cigar|marlboro|tabac|tobacc|smok/i;

/** Ids of the categories safe mode disguises. */
export function hiddenCategoryIds(categories: Category[]): Set<string> {
  return new Set(categories.filter((c) => HIDDEN_CATEGORY.test(c.label)).map((c) => c.id));
}

/** Categories with the hidden ones relabelled; others returned as-is. */
export function disguiseCategories(categories: Category[], hidden: Set<string>): Category[] {
  return categories.map((c) => (hidden.has(c.id) ? { ...c, label: SAFE_LABEL } : c));
}

/** Transactions with hidden merchants, notes and split lines masked. */
export function disguiseTransactions(items: Transaction[], hidden: Set<string>): Transaction[] {
  return items.map((t) => {
    const lines = t.items?.map((i) =>
      hidden.has(i.categoryId) ? { ...i, description: SAFE_LABEL } : i
    );
    const linesChanged = Boolean(lines?.some((l, idx) => l !== t.items?.[idx]));
    const allLinesHidden = Boolean(lines?.length) && lines!.every((l) => hidden.has(l.categoryId));
    const maskWhole =
      hidden.has(t.categoryId) || allLinesHidden || HIDDEN_MERCHANT.test(t.merchant);
    if (!maskWhole && !linesChanged) return t;
    return {
      ...t,
      ...(maskWhole && { merchant: SAFE_LABEL, notes: undefined }),
      ...(linesChanged && { items: lines }),
    };
  });
}

/** Turn safe mode on/off for this device and notify listeners. */
export function setSafeMode(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // Storage disabled — the event still updates this session.
  }
  window.dispatchEvent(new Event(SAFE_MODE_EVENT));
}

/** Whether safe mode is on for this device. */
export function isSafeModeOn(): boolean {
  try {
    return typeof window !== "undefined" && localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
