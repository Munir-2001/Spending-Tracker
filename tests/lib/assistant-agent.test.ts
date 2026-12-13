import { describe, expect, it, vi } from "vitest";
import { runAgent, type ModelFn } from "@/lib/assistant/agent";
import type { AssistantContext } from "@/lib/assistant/types";

const ctx: AssistantContext = {
  today: "2026-12-13",
  baseCurrency: "EUR",
  accounts: [{ id: "rev", name: "Revolut Wallet", currency: "EUR" }],
  assets: [],
  categories: [{ id: "din", name: "Dining", kind: "expense" }],
  events: [],
  people: [],
  recentMerchants: [],
};

const call = (name: string, args: unknown, id = "c1") => ({
  id,
  type: "function" as const,
  function: { name, arguments: JSON.stringify(args) },
});

const coffee = {
  items: [{ date: "2026-12-12", merchant: "Cappuccino", amount: 2, direction: "expense", accountId: "rev", categoryId: "din" }],
};

describe("runAgent", () => {
  it("returns the model's text when it calls no tools", async () => {
    const model: ModelFn = vi.fn().mockResolvedValue({ content: "Hi!", toolCalls: [] });
    const out = await runAgent({ system: "s", history: [{ role: "user", content: "hi" }], ctx, model, search: () => [] });
    expect(out).toEqual({ reply: "Hi!", proposals: [] });
  });

  it("collects proposals without another model call", async () => {
    const model: ModelFn = vi.fn().mockResolvedValue({ content: null, toolCalls: [call("propose_transactions", coffee)] });
    const out = await runAgent({ system: "s", history: [{ role: "user", content: "coffee" }], ctx, model, search: () => [] });
    expect(model).toHaveBeenCalledTimes(1);
    expect(out.proposals).toHaveLength(1);
    expect(out.proposals[0]).toMatchObject({ kind: "transactions" });
    expect(out.reply).toMatch(/confirm/i);
  });

  it("runs read tools and feeds results back to the model", async () => {
    const search = vi.fn().mockReturnValue([{ date: "2026-12-12", merchant: "Cappuccino" }]);
    const model = vi
      .fn<ModelFn>()
      .mockResolvedValueOnce({ content: null, toolCalls: [call("search_transactions", { from: "2026-12-12" })] })
      .mockResolvedValueOnce({ content: "Already logged.", toolCalls: [] });
    const out = await runAgent({ system: "s", history: [{ role: "user", content: "coffee" }], ctx, model, search });
    expect(search).toHaveBeenCalledWith({ from: "2026-12-12" });
    const secondCall = model.mock.calls[1][0];
    expect(secondCall.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
    expect(out).toEqual({ reply: "Already logged.", proposals: [] });
  });

  it("sends validation errors back so the model can correct itself", async () => {
    const bad = { items: [{ ...coffee.items[0], accountId: "nope" }] };
    const model = vi
      .fn<ModelFn>()
      .mockResolvedValueOnce({ content: null, toolCalls: [call("propose_transactions", bad)] })
      .mockResolvedValueOnce({ content: null, toolCalls: [call("propose_transactions", coffee, "c2")] });
    const out = await runAgent({ system: "s", history: [{ role: "user", content: "coffee" }], ctx, model, search: () => [] });
    expect(model.mock.calls[1][0].at(-1)).toMatchObject({ content: expect.stringMatching(/error/i) });
    expect(out.proposals).toHaveLength(1);
  });

  it("stops after the step limit", async () => {
    const model: ModelFn = vi.fn().mockResolvedValue({ content: null, toolCalls: [call("search_transactions", {})] });
    const out = await runAgent({ system: "s", history: [{ role: "user", content: "x" }], ctx, model, search: () => [], maxSteps: 3 });
    expect(model).toHaveBeenCalledTimes(3);
    expect(out.reply).toMatch(/couldn't/i);
  });

  it("reports when the model is unavailable", async () => {
    const model: ModelFn = vi.fn().mockResolvedValue(null);
    const out = await runAgent({ system: "s", history: [{ role: "user", content: "x" }], ctx, model, search: () => [] });
    expect(out.reply).toMatch(/unavailable/i);
  });
});
