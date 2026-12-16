import "server-only";

/**
 * Shared per-user daily limit for everything that spends AI quota: the
 * assistant, voice transcription and voice parsing. Backed by the
 * `consume_assistant_quota` RPC (migration 0026), which counts only the
 * caller's own row and can't be reset by the user.
 */
import { quotaAllows } from "@/lib/ai-quota";
import { createClient } from "@/lib/supabase/server";
import { SUPABASE_CONFIGURED } from "@/lib/supabase/config";

const DEFAULT_DAILY_LIMIT = 100;

export function aiDailyLimit(): number {
  const n = Number(process.env.AI_DAILY_LIMIT ?? process.env.ASSISTANT_DAILY_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DAILY_LIMIT;
}

/** Count one AI call against today's limit. False = over the limit (or quota unavailable). */
export async function consumeAiQuota(): Promise<boolean> {
  if (!SUPABASE_CONFIGURED) return true; // local demo mode, single user
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("consume_assistant_quota", { p_limit: aiDailyLimit() });
  if (error) console.error("[ai-quota] quota check error:", error.code, error.message);
  return quotaAllows(data, error);
}

export function quotaExceededResponse(): Response {
  return Response.json(
    { error: `You've reached today's limit of ${aiDailyLimit()} AI requests. It resets tomorrow.` },
    { status: 429 }
  );
}
