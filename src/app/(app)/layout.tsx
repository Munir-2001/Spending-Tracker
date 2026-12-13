import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Search } from "lucide-react";

import { AppSidebar } from "@/components/app-sidebar";
import { DataLoadError } from "@/components/data-load-error";
import { ModeToggle } from "@/components/mode-toggle";
import { PrivacyToggle } from "@/components/privacy-toggle";
import { SafeModeToggle } from "@/components/safe-mode-toggle";
import { AssistantPanel } from "@/components/assistant/assistant-panel";
import { PrivacyGate } from "@/components/privacy-gate";
import { TransactionsProvider } from "@/components/transactions/transactions-provider";
import { InvoicesProvider } from "@/components/invoices/invoices-provider";
import { EventsProvider } from "@/components/events/events-provider";
import { PlanProvider } from "@/components/plan-provider";
import { WorkspaceProvider } from "@/components/workspaces/workspace-provider";
import { NewTransactionButton } from "@/components/transactions/new-transaction-button";
import { VoiceCapture } from "@/components/transactions/voice-capture";
import { RouteProgress } from "@/components/ui/route-progress";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import {
  getCurrentUser,
  getEntitlement,
  getSettings,
  listWorkspaces,
  getActiveWorkspace,
  listAccounts,
  listAssets,
  listAllLots,
  listBudgets,
  listCategories,
  listClients,
  listEvents,
  listGoals,
  listInvoices,
  listPaymentAccounts,
  listNetWorthSnapshots,
  listRecurring,
  listTransactions,
} from "@/server/actions";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";

// The app is private + auth-gated — keep every page out of search indexes.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Resilient load: a transient backend error shouldn't 500 the whole app.
  // Fall back to empty data so the shell still renders; the user can retry.
  let initialTransactions: Awaited<ReturnType<typeof listTransactions>> = [];
  let initialAccounts: Awaited<ReturnType<typeof listAccounts>> = [];
  let initialCategories: Awaited<ReturnType<typeof listCategories>> = [];
  let initialBudgets: Awaited<ReturnType<typeof listBudgets>> = [];
  let initialAssets: Awaited<ReturnType<typeof listAssets>> = [];
  let initialLots: Awaited<ReturnType<typeof listAllLots>> = [];
  let initialGoals: Awaited<ReturnType<typeof listGoals>> = [];
  let initialEvents: Awaited<ReturnType<typeof listEvents>> = [];
  let initialRecurring: Awaited<ReturnType<typeof listRecurring>> = [];
  let initialClients: Awaited<ReturnType<typeof listClients>> = [];
  let initialInvoices: Awaited<ReturnType<typeof listInvoices>> = [];
  let initialPaymentAccounts: Awaited<
    ReturnType<typeof listPaymentAccounts>
  > = [];
  let initialSnapshots: Awaited<ReturnType<typeof listNetWorthSnapshots>> = [];
  let initialSettings: Awaited<ReturnType<typeof getSettings>> = {
    baseCurrency: "USD",
    rates: {},
  };
  let user: Awaited<ReturnType<typeof getCurrentUser>> = null;
  let entitlement: Awaited<ReturnType<typeof getEntitlement>> = {
    pro: false,
    trialing: false,
    founding: false,
  };
  let workspaces: Awaited<ReturnType<typeof listWorkspaces>> = [];
  let activeWorkspaceId = "";
  let loadFailed = false;

  try {
    [
      initialTransactions,
      initialAccounts,
      initialCategories,
      initialBudgets,
      initialAssets,
      initialLots,
      initialGoals,
      initialEvents,
      initialRecurring,
      initialClients,
      initialInvoices,
      initialPaymentAccounts,
      initialSnapshots,
      initialSettings,
      user,
      entitlement,
      workspaces,
      activeWorkspaceId,
    ] = await Promise.all([
      listTransactions(),
      listAccounts(),
      listCategories(),
      listBudgets(),
      listAssets(),
      listAllLots(),
      listGoals(),
      listEvents(),
      listRecurring(),
      listClients(),
      listInvoices(),
      listPaymentAccounts(),
      listNetWorthSnapshots(),
      getSettings(),
      getCurrentUser(),
      getEntitlement(),
      listWorkspaces(),
      getActiveWorkspace(),
    ]);
  } catch (err) {
    // Re-throw Next's control-flow signals (dynamic-rendering bailout, redirect,
    // notFound) — they carry a `digest` and swallowing them breaks rendering.
    if (err && typeof err === "object" && "digest" in err) throw err;
    // A genuine data-load failure: don't fall through with empty data (that
    // would render an error as an empty account). Log it and show a distinct,
    // retryable error state instead.
    console.error("[AppLayout] failed to load initial data:", err);
    loadFailed = true;
  }

  if (loadFailed) return <DataLoadError />;

  // Hard paywall: the app requires an active subscription or trial. Unentitled
  // users are sent to the paywall (which lives outside this gated layout).
  // Local file mode returns pro:true, so dev is never gated.
  if (!entitlement.pro) redirect("/paywall");

  // The active workspace keys the data providers — switching workspaces changes
  // this id, remounting them so they re-seed from the refreshed per-workspace data.
  const activeId = activeWorkspaceId || workspaces[0]?.id || "";

  return (
    <SidebarProvider>
      {/* Covers the app on every load and asks whether to blur amounts before
          anything is revealed. */}
      <PrivacyGate />
      <RouteProgress />
      <PlanProvider value={entitlement}>
      <WorkspaceProvider value={{ workspaces, activeId }}>
      <ConfirmProvider>
      {/* Outside TransactionsProvider so the add-expense dialog can pick an event. */}
      <EventsProvider key={activeId} initialEvents={initialEvents}>
      <TransactionsProvider
        key={activeId}
        initialTransactions={initialTransactions}
        initialAccounts={initialAccounts}
        initialCategories={initialCategories}
        initialBudgets={initialBudgets}
        initialAssets={initialAssets}
        initialLots={initialLots}
        initialGoals={initialGoals}
        initialRecurring={initialRecurring}
        initialSnapshots={initialSnapshots}
        initialSettings={initialSettings}
      >
      <InvoicesProvider
        key={activeId}
        initialClients={initialClients}
        initialInvoices={initialInvoices}
        initialPaymentAccounts={initialPaymentAccounts}
      >
        <AppSidebar user={user} />
        <SidebarInset className="bg-background">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-border/60 bg-background/80 px-4 backdrop-blur-md md:px-6">
          <SidebarTrigger className="-ml-1 text-muted-foreground" />
          <div className="hidden items-center gap-2 rounded-lg border border-border/60 bg-card/50 px-3 py-1.5 text-sm text-muted-foreground sm:flex">
            <Search className="size-4" />
            <span className="pr-8">Search transactions…</span>
            <kbd className="rounded border border-border/70 bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              ⌘K
            </kbd>
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <PrivacyToggle />
            <SafeModeToggle />
            <ModeToggle />
            <VoiceCapture />
            <AssistantPanel />
            <NewTransactionButton />
          </div>
        </header>
        <main className="flex-1">{children}</main>
        </SidebarInset>
      </InvoicesProvider>
      </TransactionsProvider>
      </EventsProvider>
      </ConfirmProvider>
      </WorkspaceProvider>
      </PlanProvider>
    </SidebarProvider>
  );
}
