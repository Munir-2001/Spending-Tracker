import "server-only";

/**
 * Server side of the in-app assistant: loads the signed-in user's context,
 * enforces the daily message limit, and runs the agent over the shared free LLM
 * chain. All data reads go through the normal RLS/workspace-scoped actions, so
 * the assistant only ever sees the current user's active workspace.
 */
import { isLotPriced } from "@/lib/asset-funding";
import { runAgent } from "@/lib/assistant/agent";
import { buildSystemPrompt } from "@/lib/assistant/prompt";
import { searchTransactions } from "@/lib/assistant/tools";
import type { AssistantContext, AssistantResponse, ChatTurn } from "@/lib/assistant/types";
import { createClient } from "@/lib/supabase/server";
import { SUPABASE_CONFIGURED } from "@/lib/supabase/config";
import {
  getSettings,
  listAccounts,
  listAssets,
  listCategories,
  listEvents,
  listTransactions,
} from "@/server/actions";
import { chat } from "@/server/llm";

const DEFAULT_DAILY_LIMIT = 50;
const RECENT_MERCHANTS = 40;

export function dailyLimit(): number {
  const n = Number(process.env.ASSISTANT_DAILY_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DAILY_LIMIT;
}

/**
 * Count one message against today's limit. Returns false when over it. Fails
 * open (allows) when the 0026 migration isn't applied, so the feature still works.
 */
export async function consumeQuota(): Promise<boolean> {
  if (!SUPABASE_CONFIGURED) return true;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("consume_assistant_quota", {
    p_limit: dailyLimit(),
  });
  if (error) {
    console.error("[assistant] quota check skipped (apply migration 0026):", error.message);
    return true;
  }
  return data === true;
}

async function loadContext(today: string) {
  const [accounts, assets, categories, events, items, settings] = await Promise.all([
    listAccounts(),
    listAssets(),
    listCategories(),
    listEvents(),
    listTransactions(),
    getSettings(),
  ]);
  const people = new Set<string>();
  const merchants = new Set<string>();
  for (const t of items) {
    if (t.reimbursement?.person) people.add(t.reimbursement.person);
    if (!t.isTransfer && merchants.size < RECENT_MERCHANTS) merchants.add(t.merchant);
  }
  const ctx: AssistantContext = {
    today,
    baseCurrency: settings.baseCurrency,
    accounts: accounts
      .filter((a) => !a.isGroup)
      .map((a) => ({ id: a.id, name: a.name, currency: a.currency })),
    // Gold/crypto are valued from purchase lots; the app rejects plain transfers
    // into them (buys go through the asset's "Paid from"), so don't offer them.
    assets: assets
      .filter((a) => !isLotPriced(a.type))
      .map((a) => ({ id: a.id, name: a.name, currency: a.currency })),
    categories: categories.map((c) => ({ id: c.id, name: c.label, kind: c.kind })),
    events: events.map((e) => ({ id: e.id, name: e.name })),
    people: [...people],
    recentMerchants: [...merchants],
  };
  return { ctx, items, defaultAccountId: settings.defaultAccountId ?? null };
}

/** Run one assistant turn for the signed-in user. */
export async function runAssistant(history: ChatTurn[], today: string): Promise<AssistantResponse> {
  const { ctx, items, defaultAccountId } = await loadContext(today);
  return runAgent({
    system: buildSystemPrompt(ctx, defaultAccountId),
    history,
    ctx,
    model: (messages, tools) => chat(messages, { tools, timeoutMs: 20_000 }),
    search: (args) => searchTransactions(items, args, ctx),
  });
}
