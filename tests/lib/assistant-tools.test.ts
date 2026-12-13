import { describe, expect, it } from "vitest";
import {
  searchTransactions,
  toTransactionProposal,
  toTransferProposal,
} from "@/lib/assistant/tools";
import type { AssistantContext } from "@/lib/assistant/types";
import type { Transaction } from "@/lib/data";

const ctx: AssistantContext = {
  today: "2026-12-13",
  baseCurrency: "EUR",
  accounts: [
    { id: "rev", name: "Revolut Wallet", currency: "EUR" },
    { id: "usd", name: "Cash (USD)", currency: "USD" },
    { id: "mzn", name: "Meezan", currency: "PKR" },
  ],
  assets: [{ id: "crypto", name: "Crypto Assets", currency: "EUR" }],
  categories: [
    { id: "din", name: "Dining", kind: "expense" },
    { id: "inc", name: "Income", kind: "income" },
  ],
  events: [{ id: "ire", name: "Ireland trip" }],
  people: ["Waqar Abbasi"],
  recentMerchants: ["Coop"],
};

describe("toTransactionProposal", () => {
  it("converts major-unit expenses into signed minor units in the account currency", () => {
    const r = toTransactionProposal(
      { items: [{ date: "2026-12-11", merchant: "Cappuccino", amount: 2, direction: "expense", accountId: "rev", categoryId: "din" }] },
      ctx
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.proposal.items[0]).toMatchObject({
      merchant: "Cappuccino",
      amount: -200,
      currency: "EUR",
      accountId: "rev",
      categoryId: "din",
      date: "2026-12-11",
    });
  });

  it("uses whole rupees for PKR and records who owes it back", () => {
    const r = toTransactionProposal(
      {
        items: [
          { date: "2026-12-02", merchant: "Sent to Waqar Abbasi", amount: 350000, direction: "expense", accountId: "mzn", categoryId: "din", owedBy: { person: "Waqar Abbasi" } },
        ],
      },
      ctx
    );
    expect(r.ok && r.proposal.items[0]).toMatchObject({
      amount: -350000,
      currency: "PKR",
      reimbursement: { person: "Waqar Abbasi", amount: 350000, note: "" },
    });
  });

  it("keeps income positive and links events", () => {
    const r = toTransactionProposal(
      { items: [{ date: "2026-12-11", merchant: "Reimbursement", amount: 962, direction: "income", accountId: "rev", categoryId: "inc", eventId: "ire" }] },
      ctx
    );
    expect(r.ok && r.proposal.items[0]).toMatchObject({ amount: 96200, eventId: "ire" });
  });

  it("rejects ids that aren't the user's own", () => {
    const r = toTransactionProposal(
      { items: [{ date: "2026-12-11", merchant: "X", amount: 1, direction: "expense", accountId: "someone-else", categoryId: "din" }] },
      ctx
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/account/i);
  });

  it("rejects malformed arguments", () => {
    expect(toTransactionProposal({ items: [{ amount: "two" }] }, ctx).ok).toBe(false);
    expect(toTransactionProposal({ items: [] }, ctx).ok).toBe(false);
  });
});

describe("toTransferProposal", () => {
  it("builds a cross-currency account transfer", () => {
    const r = toTransferProposal(
      { date: "2026-11-30", fromId: "rev", toId: "usd", amount: 459, toAmount: 500, note: "Zirek" },
      ctx
    );
    expect(r.ok && r.proposal.input).toEqual({
      fromKind: "account",
      fromId: "rev",
      toKind: "account",
      toId: "usd",
      amount: 45900,
      toAmount: 50000,
      date: "2026-11-30",
      note: "Zirek",
    });
  });

  it("detects asset destinations and defaults toAmount for same currency", () => {
    const r = toTransferProposal({ date: "2026-12-06", fromId: "rev", toId: "crypto", amount: 1000 }, ctx);
    expect(r.ok && r.proposal.input).toMatchObject({ toKind: "asset", amount: 100000, toAmount: 100000 });
  });

  it("requires toAmount when currencies differ", () => {
    const r = toTransferProposal({ date: "2026-11-30", fromId: "rev", toId: "usd", amount: 459 }, ctx);
    expect(r.ok).toBe(false);
  });
});

describe("searchTransactions", () => {
  const t = (over: Partial<Transaction>): Transaction => ({
    id: "t", date: "2026-12-11", merchant: "Coop", categoryId: "din", accountId: "rev", amount: -1362, currency: "EUR", ...over,
  });
  const items = [
    t({ id: "a", date: "2026-12-09", merchant: "Cappuccino", amount: -200 }),
    t({ id: "b", date: "2026-12-11", merchant: "Coop" }),
    t({ id: "c", date: "2026-11-01", merchant: "Old", accountId: "mzn", currency: "PKR", amount: -5000 }),
  ];

  it("filters by date range, text and account and formats readable rows", () => {
    const rows = searchTransactions(items, { from: "2026-12-01", text: "coop" }, ctx);
    expect(rows).toEqual([
      { date: "2026-12-11", merchant: "Coop", amount: "-13.62 EUR", account: "Revolut Wallet", category: "Dining" },
    ]);
    expect(searchTransactions(items, { accountId: "mzn" }, ctx)).toHaveLength(1);
  });
});
