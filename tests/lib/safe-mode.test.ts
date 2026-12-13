import { describe, expect, it } from "vitest";
import {
  SAFE_LABEL,
  disguiseCategories,
  disguiseTransactions,
  hiddenCategoryIds,
} from "@/lib/safe-mode";
import type { Category, Transaction } from "@/lib/data";

const cat = (id: string, label: string): Category => ({
  id,
  label,
  kind: "expense",
  tint: "#999",
  parentId: null,
});

const txn = (over: Partial<Transaction>): Transaction => ({
  id: "t1",
  date: "2026-12-11",
  merchant: "Coop",
  categoryId: "groceries",
  accountId: "a1",
  amount: -1362,
  currency: "EUR",
  ...over,
});

const categories = [cat("groceries", "Groceries"), cat("cig", "Cigarettes")];
const hidden = hiddenCategoryIds(categories);

describe("hiddenCategoryIds", () => {
  it("flags the cigarettes category and nothing else", () => {
    expect([...hidden]).toEqual(["cig"]);
  });
});

describe("disguiseCategories", () => {
  it("relabels hidden categories and leaves the rest untouched", () => {
    const out = disguiseCategories(categories, hidden);
    expect(out.map((c) => c.label)).toEqual(["Groceries", SAFE_LABEL]);
    expect(out[0]).toBe(categories[0]);
    expect(categories[1].label).toBe("Cigarettes"); // input not mutated
  });
});

describe("disguiseTransactions", () => {
  it("masks the merchant and notes of a cigarettes expense but keeps the amount", () => {
    const t = txn({ merchant: "Marlboro Rosso (2 boxes)", categoryId: "cig", amount: -1360, notes: "2 boxes" });
    const [out] = disguiseTransactions([t], hidden);
    expect(out.merchant).toBe(SAFE_LABEL);
    expect(out.notes).toBeUndefined();
    expect(out.amount).toBe(-1360);
    expect(out.categoryId).toBe("cig");
    expect(t.merchant).toBe("Marlboro Rosso (2 boxes)"); // input not mutated
  });

  it("masks tobacco-sounding merchants filed under another category", () => {
    const [out] = disguiseTransactions(
      [txn({ merchant: "Tabaccheria Via Manci", categoryId: "groceries" })],
      hidden
    );
    expect(out.merchant).toBe(SAFE_LABEL);
  });

  it("masks hidden lines of a split but keeps an innocent merchant", () => {
    const t = txn({
      merchant: "Coop",
      items: [
        { id: "i1", categoryId: "groceries", description: "milk", amount: -200 },
        { id: "i2", categoryId: "cig", description: "cigarettes", amount: -680 },
      ],
    });
    const [out] = disguiseTransactions([t], hidden);
    expect(out.merchant).toBe("Coop");
    expect(out.items?.map((i) => i.description)).toEqual(["milk", SAFE_LABEL]);
  });

  it("returns unrelated transactions as the same objects", () => {
    const t = txn({});
    expect(disguiseTransactions([t], hidden)[0]).toBe(t);
  });
});
