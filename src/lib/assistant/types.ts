/**
 * Shared types for the in-app assistant (see ASSISTANT.md). Pure — safe to import
 * from client components, server routes and tests.
 */
import type { NewTransactionInput, TransferInput } from "@/lib/schema";

/** What the model is told about the user's own data. Ids are the only valid ids. */
export type AssistantContext = {
  today: string; // ISO date in the user's timezone
  baseCurrency: string;
  accounts: { id: string; name: string; currency: string }[];
  assets: { id: string; name: string; currency: string }[];
  categories: { id: string; name: string; kind: string }[];
  events: { id: string; name: string }[];
  /** People who've owed the user money — helps match spoken names. */
  people: string[];
  /** Recent merchant names — helps match spoken shop names. */
  recentMerchants: string[];
};

/** A write the model wants to make; only saved after the user confirms. */
export type Proposal =
  | { id: string; kind: "transactions"; items: NewTransactionInput[] }
  | { id: string; kind: "transfer"; input: TransferInput };

export type ChatTurn = { role: "user" | "assistant"; content: string };

export type AssistantResponse = {
  reply: string;
  proposals: Proposal[];
};
