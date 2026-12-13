/**
 * The assistant's agent loop. Pure: the model call and data access are injected,
 * so it's unit-testable and provider-agnostic. Read tools run immediately; write
 * tools are validated into proposals and NEVER executed here — the user confirms
 * them in the UI. Bounded by `maxSteps` model calls per user message.
 */
import type { ChatMessage, ChatReply, ToolCall } from "@/server/llm";
import {
  TOOL_DEFS,
  searchArgs,
  toTransactionProposal,
  toTransferProposal,
  type SearchArgs,
} from "@/lib/assistant/tools";
import type {
  AssistantContext,
  AssistantResponse,
  ChatTurn,
  Proposal,
} from "@/lib/assistant/types";

export type ModelFn = (
  messages: ChatMessage[],
  tools: typeof TOOL_DEFS
) => Promise<ChatReply | null>;

export const MAX_STEPS = 5;

const REPLY_PROPOSED = "Here's what I'll add — check it and tap Confirm.";
const REPLY_UNAVAILABLE = "The assistant is unavailable right now. Please try again in a moment.";
const REPLY_GAVE_UP = "Sorry, I couldn't finish that. Try rephrasing or splitting it up.";

type RunInput = {
  system: string;
  history: ChatTurn[];
  ctx: AssistantContext;
  model: ModelFn;
  search: (args: SearchArgs) => unknown[];
  maxSteps?: number;
};

function parseArgs(call: ToolCall): unknown {
  try {
    return JSON.parse(call.function.arguments || "{}");
  } catch {
    return null;
  }
}

/** Execute one tool call; proposals are pushed into `out`. Returns the tool result text. */
function runTool(
  call: ToolCall,
  ctx: AssistantContext,
  search: RunInput["search"],
  out: Proposal[]
): { content: string; isRead: boolean } {
  const args = parseArgs(call);
  if (args === null) return { content: "error: arguments were not valid JSON", isRead: true };

  switch (call.function.name) {
    case "search_transactions": {
      const parsed = searchArgs.safeParse(args);
      if (!parsed.success) return { content: `error: ${parsed.error.message}`, isRead: true };
      return { content: JSON.stringify(search(parsed.data)), isRead: true };
    }
    case "propose_transactions":
    case "propose_transfer": {
      const r =
        call.function.name === "propose_transactions"
          ? toTransactionProposal(args, ctx)
          : toTransferProposal(args, ctx);
      if (!r.ok) return { content: `error: ${r.error}. Fix it and call the tool again.`, isRead: true };
      out.push(r.proposal);
      return { content: "Proposed. Waiting for the user to confirm.", isRead: false };
    }
    default:
      return { content: `error: unknown tool "${call.function.name}"`, isRead: true };
  }
}

export async function runAgent(input: RunInput): Promise<AssistantResponse> {
  const { ctx, model, search } = input;
  const maxSteps = input.maxSteps ?? MAX_STEPS;
  const messages: ChatMessage[] = [{ role: "system", content: input.system }, ...input.history];
  const proposals: Proposal[] = [];

  for (let step = 0; step < maxSteps; step++) {
    const reply = await model([...messages], TOOL_DEFS);
    if (!reply) return { reply: REPLY_UNAVAILABLE, proposals };
    if (!reply.toolCalls.length) return { reply: reply.content ?? REPLY_PROPOSED, proposals };

    messages.push({ role: "assistant", content: reply.content, tool_calls: reply.toolCalls });
    let needsModel = false;
    for (const call of reply.toolCalls) {
      const { content, isRead } = runTool(call, ctx, search, proposals);
      messages.push({ role: "tool", tool_call_id: call.id, content });
      needsModel ||= isRead;
    }
    // Only valid proposals this round — no need to spend another model call.
    if (!needsModel) return { reply: reply.content ?? REPLY_PROPOSED, proposals };
  }
  return { reply: proposals.length ? REPLY_PROPOSED : REPLY_GAVE_UP, proposals };
}
