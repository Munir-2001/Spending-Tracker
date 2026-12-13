import "server-only";

/**
 * Server-side LLM call for voice/receipt parsing, over the shared free model
 * chain in `@/server/llm`. When no key is set, the caller degrades to the
 * in-browser fallback.
 *
 * The model only ever proposes a draft the user reviews; it never writes to the
 * ledger. Prompts carry the user's own transcript, which is their data.
 */
import { chat } from "@/server/llm";

export { hasServerProvider } from "@/server/llm";

/**
 * Run the prompt through the fallback chain. Returns the first non-empty
 * completion, or null if every configured provider fails or none is configured.
 */
export async function extractViaServer(prompt: string): Promise<string | null> {
  const reply = await chat([{ role: "user", content: prompt }], { json: true });
  return reply?.content ?? null;
}
