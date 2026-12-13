"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, SendHorizontal, Sparkles, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { INITIAL_CARD, ProposalCard, type CardState } from "@/components/assistant/proposal-card";
import { useVoiceRecorder } from "@/hooks/use-voice-recorder";
import type { AssistantResponse, ChatTurn, Proposal } from "@/lib/assistant/types";

type Message = ChatTurn & { id: string; proposals?: Proposal[]; isError?: boolean };

const EXAMPLES = [
  "2 cappuccinos and €12.70 cigarettes yesterday",
  "Moved €1,000 from Revolut to crypto today",
  "What did I spend on dining this week?",
];

const localToday = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};
const newId = () => Math.random().toString(36).slice(2);

/** Header button + side panel: chat or speak to add and review transactions. */
export function AssistantPanel() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  // Card state lives here (not in the card) so Saved survives closing the panel.
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const endRef = useRef<HTMLDivElement>(null);
  const voice = useVoiceRecorder((text) => void send(text));

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy, voice.live]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || busy) return;
    const next: Message[] = [...messages, { id: newId(), role: "user", content }];
    setMessages(next);
    setDraft("");
    setBusy(true);
    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: next.filter((m) => !m.isError).map(({ role, content: c }) => ({ role, content: c })),
          today: localToday(),
        }),
      });
      const data = (await res.json().catch(() => null)) as (AssistantResponse & { error?: string }) | null;
      const reply: Message =
        res.ok && data?.reply
          ? { id: newId(), role: "assistant", content: data.reply, proposals: data.proposals }
          : { id: newId(), role: "assistant", content: data?.error ?? "Something went wrong.", isError: true };
      setMessages((m) => [...m, reply]);
    } catch {
      setMessages((m) => [
        ...m,
        { id: newId(), role: "assistant", content: "Couldn't reach the assistant.", isError: true },
      ]);
    } finally {
      setBusy(false);
    }
  }

  const listening = voice.recording || voice.transcribing;

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="size-9 text-muted-foreground"
        onClick={() => setOpen(true)}
        aria-label="Open assistant"
        title="Assistant"
      >
        <Sparkles className="size-[18px]" />
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="border-b border-border/60 px-4 py-3">
            <SheetTitle className="flex items-center gap-2 text-base">
              <Sparkles className="size-4" /> Assistant
            </SheetTitle>
            <SheetDescription className="text-xs">
              Type or speak. Nothing is saved until you tap Confirm.
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {messages.length === 0 && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">Try:</p>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => void send(ex)}
                    className="block w-full rounded-lg border border-border/60 px-3 py-2 text-left text-sm hover:bg-muted"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={m.role === "user" ? "flex justify-end" : "space-y-2"}>
                <p
                  className={
                    m.role === "user"
                      ? "max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground"
                      : `text-sm ${m.isError ? "text-destructive" : ""}`
                  }
                >
                  {m.content}
                </p>
                {m.proposals?.map((p) => (
                  <ProposalCard
                    key={p.id}
                    proposal={p}
                    state={cards[p.id] ?? INITIAL_CARD}
                    onChange={(next) => setCards((c) => ({ ...c, [p.id]: next }))}
                  />
                ))}
              </div>
            ))}
            {listening && (
              <div className="flex justify-end">
                <p className="max-w-[85%] rounded-2xl rounded-br-sm border border-dashed border-primary/50 px-3 py-2 text-sm text-muted-foreground">
                  <Mic className="mr-1.5 inline size-3.5 align-[-2px]" />
                  {voice.live || (voice.transcribing ? "Transcribing…" : "Listening…")}
                </p>
              </div>
            )}
            {busy && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Thinking…
              </p>
            )}
            <div ref={endRef} />
          </div>

          <form
            className="flex items-end gap-2 border-t border-border/60 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void send(draft);
            }}
          >
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(draft);
                }
              }}
              rows={1}
              maxLength={2000}
              placeholder={voice.transcribing ? "Transcribing…" : "e.g. €7.69 at Eurospin today"}
              className="max-h-32 min-h-9 flex-1 resize-none rounded-lg border border-border/70 bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              disabled={busy}
            />
            <Button
              type="button"
              size="icon"
              variant={voice.recording ? "destructive" : "ghost"}
              onClick={voice.toggle}
              disabled={busy || voice.transcribing}
              aria-label={voice.recording ? "Stop recording" : "Speak"}
            >
              {voice.transcribing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : voice.recording ? (
                <Square className="size-4" />
              ) : (
                <Mic className="size-4" />
              )}
            </Button>
            <Button type="submit" size="icon" disabled={busy || listening || !draft.trim()} aria-label="Send">
              <SendHorizontal className="size-4" />
            </Button>
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}
