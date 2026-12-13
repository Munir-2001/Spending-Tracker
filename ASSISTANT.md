# Ledger Assistant — plan

A chat (and voice) assistant inside the app that turns "2 cappuccinos and 12.70
cigarettes yesterday from Revolut" into real entries. Works for every user —
no Claude/ChatGPT/Gemini subscription needed.

## Principles

1. **The model proposes, the user confirms.** The model never writes. Write tools
   return *proposals* that render as confirmation cards; tapping **Confirm** saves
   through the same provider actions the normal forms use (`addTransaction`,
   `recordTransfer`), so validation, encryption and workspace scoping are shared.
2. **Free and light by default.** Reuse the existing free OpenAI-compatible chain
   (`src/server/llm.ts`: Groq `gpt-oss-120b` → `gpt-oss-20b` → OpenRouter free).
   Vercel only relays requests; no GPUs, no new servers.
3. **Bounded.** Max agent steps per message, trimmed history, capped message
   length, and a per-user daily message limit.
4. **Provider-agnostic.** Any OpenAI-compatible endpoint (Groq, OpenRouter,
   Mistral, Gemini's OpenAI endpoint, a self-hosted vLLM box) is one config entry.

## Architecture

```
AssistantPanel (client)  ── POST /api/assistant {messages}
   │                              │ auth (Supabase session) + daily limit
   │                              │ context: today, accounts, categories, events,
   │                              │          people, recent merchants
   │                              ▼
   │                        runAgent (src/lib/assistant/agent.ts, pure)
   │                          loop ≤ MAX_STEPS:
   │                            model → tool calls
   │                            read tools  → executed server-side (search, balance)
   │                            write tools → collected as proposals (not executed)
   │                              ▼
   ◄────────── {reply, proposals}
   │
   └─ ProposalCard → Confirm → addTransaction / recordTransfer (existing actions)
```

Voice: mic → existing `/api/transactions/transcribe` (Groq Whisper) → text → same
flow.

## Tools (v1)

| Tool | Kind | Purpose |
|---|---|---|
| `search_transactions` | read | Date range / text / account filter — duplicate checks, "what did I spend…" |
| `get_balance` | read | Account balance as the app computes it (reconciling) |
| `propose_transactions` | write → proposal | One or more expenses/income, with category, account, event, "owed back by" |
| `propose_transfer` | write → proposal | Account ↔ account/asset, incl. currency exchange |

Accounts, categories, events and people are injected into the system prompt
(fewer steps than lookup tools). Tool arguments are validated with zod
(`src/lib/assistant/tools.ts`) and every id is checked against the user's own data.

## Accuracy

- Context lists real names so the model maps "Mizan" → Meezan, "Al-Bahab" → Al Wahab.
- Today's date is given so "yesterday" / "on the 9th" resolve correctly.
- Cards show date, merchant, amount, category and account; lines can be removed
  before confirming. Corrections are made by replying in chat.

## Limits & cost

- `ASSISTANT_DAILY_LIMIT` messages per user per day (default 50), counted in
  `assistant_usage` (migration `0026_assistant_usage.sql`). If the table is missing
  the limit is skipped and logged — the assistant still works.
- History: last 12 messages, 2,000 chars each. Agent: ≤ 5 model calls per message.
- Free tiers cost €0. Paid fallback models are fractions of a cent per message.

## Phases

1. **v1 (now):** shared LLM client, agent loop + tools with tests, `/api/assistant`,
   panel with chat + voice + confirmation cards, daily limit.
2. Editable proposal fields, linking to events/loans from cards, streaming replies.
3. Bring-your-own-key (Gemini/Mistral) in Settings; per-plan limits.
4. More tools: update/delete with confirmation, repayments, statement
   reconciliation (upload PDF → missing/extra entries).
5. MCP server (`/api/mcp`) for Claude/ChatGPT users, reusing the same tools
   (requires moving server-action cores into userId-scoped service functions).

## Privacy

Messages contain the user's financial data. Prefer providers that don't train on
API data; avoid routing EU users' data to providers without adequate safeguards.
Free tiers may use data for training — document this to users before launch.
