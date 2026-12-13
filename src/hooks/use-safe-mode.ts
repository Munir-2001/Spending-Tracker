"use client";

import { useSyncExternalStore } from "react";
import { SAFE_MODE_EVENT, isSafeModeOn } from "@/lib/safe-mode";

function subscribe(onChange: () => void) {
  window.addEventListener(SAFE_MODE_EVENT, onChange);
  window.addEventListener("storage", onChange); // other tabs
  return () => {
    window.removeEventListener(SAFE_MODE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** Whether safe mode is on; re-renders when it's toggled (here or in another tab). */
export function useSafeMode(): boolean {
  return useSyncExternalStore(subscribe, isSafeModeOn, () => false);
}
