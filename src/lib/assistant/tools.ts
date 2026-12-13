/**
 * Assistant tools: the JSON schemas the model sees, plus validation that turns
 * model arguments (major units, plain ids) into the exact inputs the app's own
 * forms use. Every id is checked against the user's context, so the model can
 * only ever reference the user's own accounts, categories and events.
 */
import { z } from "zod";
import { decimalsFor, toMajorUnits, toMinorUnits } from "@/lib/currency";
import type { Transaction } from "@/lib/data";
import type { NewTransactionInput, TransferInput } from "@/lib/schema";
import type { ToolDef } from "@/server/llm";
import type { AssistantContext, Proposal } from "@/lib/assistant/types";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");
const money = z.number().positive().finite();

const txItem = z.object({
  date: isoDate,
  merchant: z.string().trim().min(1).max(120),
  amount: money,
  direction: z.enum(["expense", "income"]),
  accountId: z.string().min(1),
  categoryId: z.string().min(1),
  currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
  eventId: z.string().min(1).optional(),
  owedBy: z
    .object({ person: z.string().trim().min(1).max(80), amount: money.optional() })
    .optional(),
});
const proposeTxArgs = z.object({ items: z.array(txItem).min(1).max(25) });

const proposeTransferArgs = z.object({
  date: isoDate,
  fromId: z.string().min(1),
  toId: z.string().min(1),
  amount: money,
  toAmount: money.optional(),
  note: z.string().max(200).optional(),
});

export const searchArgs = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  text: z.string().max(80).optional(),
  accountId: z.string().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
export type SearchArgs = z.infer<typeof searchArgs>;

export const TOOL_DEFS: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "search_transactions",
      description:
        "Search the user's existing transactions. Use it to check for duplicates before proposing, or to answer questions about past spending.",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "Start date YYYY-MM-DD (inclusive)" },
          to: { type: "string", description: "End date YYYY-MM-DD (inclusive)" },
          text: { type: "string", description: "Case-insensitive text in the description" },
          accountId: { type: "string" },
          limit: { type: "integer", description: "Max rows (default 30)" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_transactions",
      description:
        "Propose one or more expenses or income entries. They are NOT saved until the user confirms. Amounts are positive, in normal units (2.50 = two and a half).",
      parameters: {
        type: "object",
        required: ["items"],
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              required: ["date", "merchant", "amount", "direction", "accountId", "categoryId"],
              properties: {
                date: { type: "string", description: "YYYY-MM-DD" },
                merchant: { type: "string", description: "Short description, e.g. 'Cappuccino' or 'Coop'" },
                amount: { type: "number", description: "Positive amount in normal units" },
                direction: { type: "string", enum: ["expense", "income"] },
                accountId: { type: "string" },
                categoryId: { type: "string" },
                currency: { type: "string", description: "Only if different from the account's currency" },
                eventId: { type: "string" },
                owedBy: {
                  type: "object",
                  description: "Set when someone has to pay this back to the user",
                  properties: {
                    person: { type: "string" },
                    amount: { type: "number", description: "Owed amount if not the full amount" },
                  },
                  required: ["person"],
                },
              },
            },
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_transfer",
      description:
        "Propose moving money between the user's own accounts or assets (incl. currency exchange). Not income or spending. Not saved until confirmed.",
      parameters: {
        type: "object",
        required: ["date", "fromId", "toId", "amount"],
        properties: {
          date: { type: "string", description: "YYYY-MM-DD" },
          fromId: { type: "string", description: "Source account or asset id" },
          toId: { type: "string", description: "Destination account or asset id" },
          amount: { type: "number", description: "Amount leaving the source, in its currency" },
          toAmount: { type: "number", description: "Amount arriving, in the destination currency (required if currencies differ)" },
          note: { type: "string" },
        },
      },
    },
  },
];

export type ProposalResult<P> = { ok: true; proposal: P } | { ok: false; error: string };

/** Proposal id — also the base of the idempotency key sent on Confirm. */
const newId = () => crypto.randomUUID();

function zodError(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; ");
}

/** Validate `propose_transactions` args into NewTransactionInput[]. */
export function toTransactionProposal(
  raw: unknown,
  ctx: AssistantContext
): ProposalResult<Extract<Proposal, { kind: "transactions" }>> {
  const parsed = proposeTxArgs.safeParse(raw);
  if (!parsed.success) return { ok: false, error: zodError(parsed.error) };

  const items: NewTransactionInput[] = [];
  for (const [i, it] of parsed.data.items.entries()) {
    const account = ctx.accounts.find((a) => a.id === it.accountId);
    if (!account) return { ok: false, error: `items.${i}: unknown accountId "${it.accountId}"` };
    if (!ctx.categories.some((c) => c.id === it.categoryId))
      return { ok: false, error: `items.${i}: unknown categoryId "${it.categoryId}"` };
    if (it.eventId && !ctx.events.some((e) => e.id === it.eventId))
      return { ok: false, error: `items.${i}: unknown eventId "${it.eventId}"` };

    const currency = (it.currency ?? account.currency).toUpperCase();
    const minor = toMinorUnits(it.amount, currency);
    items.push({
      date: it.date,
      merchant: it.merchant,
      amount: it.direction === "expense" ? -minor : minor,
      currency,
      accountId: account.id,
      categoryId: it.categoryId,
      ...(it.eventId && { eventId: it.eventId }),
      ...(it.owedBy && {
        reimbursement: {
          person: it.owedBy.person,
          amount: it.owedBy.amount ? toMinorUnits(it.owedBy.amount, currency) : minor,
          note: "",
        },
      }),
    });
  }
  return { ok: true, proposal: { id: newId(), kind: "transactions", items } };
}

/** Validate `propose_transfer` args into a TransferInput. */
export function toTransferProposal(
  raw: unknown,
  ctx: AssistantContext
): ProposalResult<Extract<Proposal, { kind: "transfer" }>> {
  const parsed = proposeTransferArgs.safeParse(raw);
  if (!parsed.success) return { ok: false, error: zodError(parsed.error) };
  const a = parsed.data;

  const find = (id: string) => {
    const acc = ctx.accounts.find((x) => x.id === id);
    if (acc) return { kind: "account" as const, currency: acc.currency };
    const asset = ctx.assets.find((x) => x.id === id);
    return asset ? { kind: "asset" as const, currency: asset.currency } : null;
  };
  const from = find(a.fromId);
  const to = find(a.toId);
  if (!from) return { ok: false, error: `unknown fromId "${a.fromId}"` };
  if (!to) return { ok: false, error: `unknown toId "${a.toId}"` };
  if (a.fromId === a.toId) return { ok: false, error: "fromId and toId must differ" };
  if (from.currency !== to.currency && a.toAmount == null)
    return { ok: false, error: `toAmount is required (${from.currency} → ${to.currency})` };

  const input: TransferInput = {
    fromKind: from.kind,
    fromId: a.fromId,
    toKind: to.kind,
    toId: a.toId,
    amount: toMinorUnits(a.amount, from.currency),
    toAmount: toMinorUnits(a.toAmount ?? a.amount, to.currency),
    date: a.date,
    note: a.note ?? "",
  };
  return { ok: true, proposal: { id: newId(), kind: "transfer", input } };
}

const DEFAULT_SEARCH_LIMIT = 30;

/** Run `search_transactions` over the user's (already loaded) transactions. */
export function searchTransactions(
  items: Transaction[],
  args: SearchArgs,
  ctx: AssistantContext
) {
  const text = args.text?.toLowerCase();
  const fmt = (minor: number, cur: string) =>
    `${toMajorUnits(minor, cur).toFixed(decimalsFor(cur))} ${cur}`;
  return items
    .filter(
      (t) =>
        (!args.from || t.date >= args.from) &&
        (!args.to || t.date <= args.to) &&
        (!args.accountId || t.accountId === args.accountId) &&
        (!text || t.merchant.toLowerCase().includes(text))
    )
    .slice(0, args.limit ?? DEFAULT_SEARCH_LIMIT)
    .map((t) => ({
      date: t.date,
      merchant: t.merchant,
      amount: fmt(t.amount, t.currency),
      account: ctx.accounts.find((a) => a.id === t.accountId)?.name ?? "?",
      category: ctx.categories.find((c) => c.id === t.categoryId)?.name ?? (t.isTransfer ? "Transfer" : "—"),
    }));
}
