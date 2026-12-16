/**
 * Paths reachable without signing in. Everything else is redirected to the
 * landing by the session proxy (`@/lib/supabase/middleware`). Keep this list
 * tight: each entry must authenticate itself or be genuinely public.
 */
export function isPublicPath(path: string): boolean {
  return (
    // Landing (hosts the Google OAuth button) and the OAuth callback.
    path === "/" ||
    path.startsWith("/auth") ||
    // Cron routes authenticate themselves with CRON_SECRET (no user session).
    path.startsWith("/api/cron") ||
    // Stripe webhook: no session, authenticated by its signature.
    path === "/api/billing/webhook" ||
    // Public invoice links (unguessable token) and their PDFs, for recipients.
    path.startsWith("/invoices/p/") ||
    // Legal pages and SEO / social / metadata assets fetched by crawlers.
    path.startsWith("/privacy") ||
    path.startsWith("/terms") ||
    path.startsWith("/opengraph-image") ||
    path.startsWith("/twitter-image") ||
    path.startsWith("/icon") ||
    path === "/robots.txt" ||
    path === "/sitemap.xml" ||
    path === "/llms.txt" ||
    path === "/manifest.webmanifest"
  );
}
