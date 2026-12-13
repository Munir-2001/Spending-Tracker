"use client";

import { ArrowRight, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppData } from "@/components/transactions/transactions-provider";
import { formatDate, formatMoney } from "@/lib/format";
import type { Proposal } from "@/lib/assistant/types";

export type CardState = { status: "pending" | "saved" | "discarded"; removed: number[] };
export const INITIAL_CARD: CardState = { status: "pending", removed: [] };

type Props = {
  proposal: Proposal;
  /** Owned by the panel so a saved card stays saved when the panel reopens. */
  state: CardState;
  onChange: (next: CardState) => void;
};

/**
 * A write the assistant wants to make. Nothing is saved until Confirm, which goes
 * through the same provider actions as the normal forms. Each write carries an
 * idempotency key derived from the proposal, so confirming twice never duplicates.
 */
export function ProposalCard({ proposal, state, onChange }: Props) {
  const { addTransaction, recordTransfer, getAccount, getCategory, assets } = useAppData();
  const { status } = state;
  const removed = new Set(state.removed);

  const holdingName = (id: string) =>
    getAccount(id)?.name ?? assets.find((a) => a.id === id)?.name ?? "?";

  const items = proposal.kind === "transactions" ? proposal.items : [];
  const kept = items.filter((_, i) => !removed.has(i));

  function confirm() {
    if (status !== "pending") return;
    onChange({ ...state, status: "saved" }); // first: blocks a double-click
    if (proposal.kind === "transactions")
      items.forEach((it, i) => {
        if (!removed.has(i)) addTransaction({ ...it, idempotencyKey: `${proposal.id}:${i}` });
      });
    else recordTransfer({ ...proposal.input, idempotencyKey: proposal.id });
  }

  const done = status !== "pending";

  return (
    <div className="rounded-xl border border-border/70 bg-card p-3 text-sm">
      {proposal.kind === "transactions" ? (
        <ul className="divide-y divide-border/60">
          {items.map((it, i) =>
            removed.has(i) ? null : (
              <li key={i} className="flex items-center gap-2 py-2 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{it.merchant}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {formatDate(it.date)} · {getCategory(it.categoryId)?.label ?? "—"} ·{" "}
                    {holdingName(it.accountId)}
                    {it.reimbursement && ` · owed by ${it.reimbursement.person}`}
                  </p>
                </div>
                <span className={`num shrink-0 tabular-nums ${it.amount > 0 ? "text-emerald-600 dark:text-emerald-400" : ""}`}>
                  {formatMoney(it.amount, { currency: it.currency, signed: true })}
                </span>
                {!done && items.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove ${it.merchant}`}
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                    onClick={() => onChange({ ...state, removed: [...state.removed, i] })}
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </li>
            )
          )}
        </ul>
      ) : (
        <div className="flex items-center gap-2">
          <span className="truncate font-medium">{holdingName(proposal.input.fromId)}</span>
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium">{holdingName(proposal.input.toId)}</span>
          <span className="num ml-auto shrink-0 tabular-nums">
            {formatMoney(proposal.input.amount, {
              currency:
                getAccount(proposal.input.fromId)?.currency ??
                assets.find((a) => a.id === proposal.input.fromId)?.currency,
            })}
          </span>
        </div>
      )}

      <div className="mt-3 flex items-center justify-end gap-2">
        {status === "saved" && (
          <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
            <Check className="size-3.5" /> Saved
          </span>
        )}
        {status === "discarded" && <span className="text-xs text-muted-foreground">Discarded</span>}
        {!done && (
          <>
            <Button size="sm" variant="ghost" onClick={() => onChange({ ...state, status: "discarded" })}>
              Discard
            </Button>
            <Button size="sm" onClick={confirm} disabled={proposal.kind === "transactions" && kept.length === 0}>
              Confirm{proposal.kind === "transactions" && kept.length > 1 ? ` ${kept.length}` : ""}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
