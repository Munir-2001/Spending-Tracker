"use client";

import { Shield, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSafeMode } from "@/hooks/use-safe-mode";
import { setSafeMode } from "@/lib/safe-mode";

/**
 * Header switch for safe mode: disguises cigarette spending as "Personal" so the
 * app can be shown to someone. Amounts and totals are unchanged.
 */
export function SafeModeToggle() {
  const on = useSafeMode();

  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-9 text-muted-foreground"
      onClick={() => setSafeMode(!on)}
      aria-pressed={on}
      aria-label={on ? "Turn off safe mode" : "Turn on safe mode"}
      title={on ? "Safe mode on — click to show everything" : "Safe mode (disguise sensitive spending)"}
    >
      {on ? <ShieldCheck className="size-[18px] text-foreground" /> : <Shield className="size-[18px]" />}
    </Button>
  );
}
