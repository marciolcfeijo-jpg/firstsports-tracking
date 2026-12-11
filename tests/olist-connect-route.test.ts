import { afterEach, expect, it, vi } from "vitest";
import { POST } from "../src/app/api/admin/olist/connect/route";

vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(async () => ({ id: "synthetic-admin" })),
}));
vi.mock("@/lib/security", () => ({
  checkOrigin: vi.fn(),
  HttpError: class extends Error {},
  noStore: { "Cache-Control": "no-store, private" },
  rateLimit: vi.fn(),
}));

afterEach(() => vi.unstubAllEnvs());

it("returns the authorization URL to the browser with a protected state cookie", async () => {
  vi.stubEnv("OLIST_CLIENT_ID", "synthetic-client");
  vi.stubEnv("OLIST_CLIENT_SECRET", "synthetic-secret");
  vi.stubEnv("APP_URL", "https://tracking.example.test");
  const response = await POST(
    new Request("https://tracking.example.test/api/admin/olist/connect", {
      method: "POST",
      headers: { Origin: "https://tracking.example.test" },
    }),
  );

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const { url } = await response.json();
  const authorization = new URL(url);
  const state = authorization.searchParams.get("state");
  expect(authorization.origin).toBe("https://accounts.tiny.com.br");
  expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(response.headers.get("set-cookie")).toContain(
    "__Host-olist-state=" + state + ".synthetic-admin",
  );
  expect(response.headers.get("set-cookie")).toMatch(
    /Secure.*HttpOnly.*SameSite=lax/i,
  );
  expect(url).not.toContain("synthetic-secret");
});
