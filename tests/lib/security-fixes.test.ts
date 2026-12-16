import { describe, expect, it } from "vitest";
import { isPublicPath } from "@/lib/public-routes";
import { quotaAllows } from "@/lib/ai-quota";

describe("isPublicPath", () => {
  it("lets recipients open public invoice links and their PDFs", () => {
    expect(isPublicPath("/invoices/p/abc123")).toBe(true);
    expect(isPublicPath("/invoices/p/abc123/pdf")).toBe(true);
  });

  it("lets Stripe reach the billing webhook (signature-verified, no session)", () => {
    expect(isPublicPath("/api/billing/webhook")).toBe(true);
  });

  it("keeps everything else behind login", () => {
    expect(isPublicPath("/invoices")).toBe(false);
    expect(isPublicPath("/invoices/abc")).toBe(false);
    expect(isPublicPath("/invoices/pricing")).toBe(false);
    expect(isPublicPath("/api/billing/checkout")).toBe(false);
    expect(isPublicPath("/api/billing/portal")).toBe(false);
    expect(isPublicPath("/api/billing/webhook-other")).toBe(false);
    expect(isPublicPath("/dashboard")).toBe(false);
    expect(isPublicPath("/api/assistant")).toBe(false);
  });

  it("keeps the existing public routes", () => {
    for (const p of ["/", "/auth/callback", "/api/cron/networth-snapshot", "/privacy", "/terms", "/robots.txt", "/sitemap.xml"])
      expect(isPublicPath(p)).toBe(true);
  });
});

describe("quotaAllows", () => {
  it("allows when the counter says the user is within the limit", () => {
    expect(quotaAllows(true, null)).toBe(true);
  });

  it("blocks when over the limit", () => {
    expect(quotaAllows(false, null)).toBe(false);
  });

  it("allows only when the quota function isn't installed yet", () => {
    expect(quotaAllows(null, { code: "PGRST202", message: "Could not find the function" })).toBe(true);
    expect(quotaAllows(null, { code: "42883", message: "function does not exist" })).toBe(true);
  });

  it("blocks on any other error instead of failing open", () => {
    expect(quotaAllows(null, { code: "57014", message: "statement timeout" })).toBe(false);
    expect(quotaAllows(null, { message: "network error" })).toBe(false);
  });
});
