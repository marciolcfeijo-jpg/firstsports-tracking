import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  exchangeOlistToken,
  olistAuthorizationUrl,
  openOlistTokens,
  sealOlistTokens,
} from "../src/lib/olist-oauth";

beforeEach(() => {
  vi.stubEnv("APP_URL", "https://tracking.example.test");
  vi.stubEnv("OLIST_CLIENT_ID", "synthetic-client");
  vi.stubEnv("OLIST_CLIENT_SECRET", "synthetic-secret");
  vi.stubEnv(
    "DOCUMENT_HMAC_KEY",
    "synthetic-encryption-seed-of-at-least-32-characters",
  );
});
afterEach(() => vi.unstubAllEnvs());

it("redirects to Olist with an exact callback and state, without exposing the secret", () => {
  const url = olistAuthorizationUrl("synthetic-state");
  expect(url.origin).toBe("https://accounts.tiny.com.br");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: "synthetic-client",
    redirect_uri: "https://tracking.example.test/api/admin/olist/callback",
    response_type: "code",
    scope: "openid",
    state: "synthetic-state",
  });
  expect(url.href).not.toContain("synthetic-secret");
});

it.each([
  [
    { code: "one-time-code" },
    {
      grant_type: "authorization_code",
      code: "one-time-code",
      redirect_uri: "https://tracking.example.test/api/admin/olist/callback",
    },
  ],
  [
    { refreshToken: "old-refresh" },
    { grant_type: "refresh_token", refresh_token: "old-refresh" },
  ],
] as const)(
  "exchanges or refreshes credentials with a form POST",
  async (input, grant) => {
    const payload = {
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 300,
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(payload));
    await expect(exchangeOlistToken(input, fetcher)).resolves.toEqual(payload);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(
      "https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/token",
    );
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      cache: "no-store",
    });
    expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({
      client_id: "synthetic-client",
      client_secret: "synthetic-secret",
      ...grant,
    });
  },
);

it("encrypts stored tokens and rejects tampering", () => {
  const tokens = {
    accessToken: "synthetic-access",
    refreshToken: "synthetic-refresh",
  };
  const sealed = sealOlistTokens(tokens);
  expect(sealed).not.toContain("synthetic-");
  expect(openOlistTokens(sealed)).toEqual(tokens);
  const corrupted = Buffer.from(sealed, "base64url");
  corrupted[28] ^= 1;
  expect(() => openOlistTokens(corrupted.toString("base64url"))).toThrow();
});
