import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { SUPABASE_CONFIGURED } from "@/lib/supabase/config";
import { consumeQuota, dailyLimit, runAssistant } from "@/server/assistant";
import { hasServerProvider } from "@/server/llm";

/**
 * `POST /api/assistant` → one assistant turn. Body: `{ messages, today }`.
 * Returns `{ reply, proposals }`; proposals are only saved after the user
 * confirms them in the UI. Requires auth and counts against the daily limit.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Up to 5 model calls at ~20s worst case each, but typically a few seconds.
export const maxDuration = 60;

const MAX_HISTORY = 12;
const MAX_CHARS = 2000;

const body = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).transform((s) => s.slice(0, MAX_CHARS)),
      })
    )
    .min(1),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export async function POST(req: Request) {
  if (SUPABASE_CONFIGURED) {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return new Response("Unauthorized", { status: 401 });
  }

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const history = parsed.data.messages.slice(-MAX_HISTORY);
  if (history.at(-1)?.role !== "user")
    return Response.json({ error: "Last message must be from the user" }, { status: 400 });

  if (!hasServerProvider())
    return Response.json({ error: "The assistant isn't configured on this server." }, { status: 503 });

  if (!(await consumeQuota()))
    return Response.json(
      { error: `You've reached today's limit of ${dailyLimit()} assistant messages. It resets tomorrow.` },
      { status: 429 }
    );

  try {
    return Response.json(await runAssistant(history, parsed.data.today));
  } catch (err) {
    console.error("[assistant] turn failed:", err);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
