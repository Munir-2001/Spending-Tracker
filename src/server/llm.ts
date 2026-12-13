import "server-only";

/**
 * Shared OpenAI-compatible LLM client over a fallback chain of FREE models:
 * Groq first (fast, generous free tier), then OpenRouter's free Llama. Used by
 * voice/receipt parsing (`@/server/extract`) and the in-app assistant. Any other
 * OpenAI-compatible endpoint (Mistral, Gemini's OpenAI API, a self-hosted vLLM
 * box) is one more entry here. Only entries with a key are tried.
 */

export type Provider = {
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string | undefined;
  /** Extra headers (OpenRouter asks for attribution headers). */
  headers?: Record<string, string>;
};

/** The fallback chain, in priority order. */
export function providers(): Provider[] {
  const groqKey = process.env.GROQ_API_KEY;
  // Groq's free chat model IDs change over time (llama-3.3-70b-versatile was
  // retired). Default to gpt-oss-120b, fall back to the smaller 20b, both on the
  // same key. Override with GROQ_MODEL.
  const groqPrimary = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
  return [
    {
      name: "groq",
      baseUrl: "https://api.groq.com/openai/v1",
      model: groqPrimary,
      apiKey: groqKey,
    },
    {
      name: "groq-fallback",
      baseUrl: "https://api.groq.com/openai/v1",
      model: "openai/gpt-oss-20b",
      apiKey: groqKey,
    },
    {
      name: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "meta-llama/llama-3.3-70b-instruct:free",
      apiKey: process.env.OPENROUTER_API_KEY,
      headers: {
        "HTTP-Referer": process.env.NEXT_PUBLIC_SITE_URL || "https://ledger.app",
        "X-Title": "Ledger",
      },
    },
  ];
}

/** True when at least one provider in the chain has an API key configured. */
export function hasServerProvider(): boolean {
  return providers().some((p) => Boolean(p.apiKey));
}

// ── Chat completions ─────────────────────────────────────────────────────────

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolDef = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type ChatReply = { content: string | null; toolCalls: ToolCall[] };

export type ChatOptions = {
  tools?: ToolDef[];
  /** Ask for a JSON object reply (no tools). */
  json?: boolean;
  temperature?: number;
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 15_000;

async function callProvider(
  provider: Provider,
  messages: ChatMessage[],
  opts: ChatOptions
): Promise<ChatReply | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${provider.apiKey}`,
        ...provider.headers,
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: opts.temperature ?? 0.1,
        ...(opts.json && { response_format: { type: "json_object" } }),
        ...(opts.tools?.length && { tools: opts.tools, tool_choice: "auto" }),
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(
        `[llm] ${provider.name} (${provider.model}) failed: ${res.status} ${body.slice(0, 300)}`
      );
      return null;
    }
    const data = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[];
    } | null;
    const msg = data?.choices?.[0]?.message;
    const content = msg?.content?.trim() ? msg.content : null;
    const toolCalls = msg?.tool_calls ?? [];
    return content || toolCalls.length ? { content, toolCalls } : null;
  } catch (err) {
    // Network error, timeout, or malformed response — let the chain try the next.
    console.error(`[llm] ${provider.name} (${provider.model}) errored:`, err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Run messages through the fallback chain. Returns the first usable reply, or
 * null when every configured provider fails or none is configured.
 */
export async function chat(
  messages: ChatMessage[],
  opts: ChatOptions = {}
): Promise<ChatReply | null> {
  for (const provider of providers()) {
    if (!provider.apiKey) continue;
    const reply = await callProvider(provider, messages, opts);
    if (reply) return reply;
  }
  return null;
}
