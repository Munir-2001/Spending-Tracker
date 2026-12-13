import { describe, expect, it } from "vitest";
import { transactionInput, transferInput } from "@/server/validation";

const tx = {
  merchant: "Cappuccino",
  amount: -200,
  categoryId: "cat",
  accountId: "acc",
  currency: "EUR",
  date: "2026-12-13",
};
const transfer = {
  fromKind: "account",
  fromId: "a",
  toKind: "account",
  toId: "b",
  amount: 100,
  toAmount: 100,
  date: "2026-12-13",
  note: "",
};

describe("idempotencyKey validation", () => {
  it("is optional", () => {
    expect(transactionInput.safeParse(tx).success).toBe(true);
    expect(transferInput.safeParse(transfer).success).toBe(true);
  });

  it("accepts a proposal-style key", () => {
    const key = "3f2b8c1e-9a4d-4e0b-8f6a-2c1d0e9b7a65:0";
    expect(transactionInput.safeParse({ ...tx, idempotencyKey: key }).success).toBe(true);
    expect(transferInput.safeParse({ ...transfer, idempotencyKey: key }).success).toBe(true);
  });

  it("rejects keys that are too short or contain odd characters", () => {
    expect(transactionInput.safeParse({ ...tx, idempotencyKey: "abc" }).success).toBe(false);
    expect(transactionInput.safeParse({ ...tx, idempotencyKey: "has spaces in it!" }).success).toBe(false);
  });
});
