import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { OlistEnviosAdapter } from "../integrations/carriers/olist-envios";
import {
  exchangeOlistToken,
  olistAuthorizationUrl,
} from "../src/lib/olist-oauth";

afterEach(() => vi.unstubAllEnvs());

it("uses the partner realm and exchanges the code with the original PKCE verifier", async () => {
  vi.stubEnv("APP_URL", "https://tracking.example.test");
  vi.stubEnv("OLIST_ENVIOS_CLIENT_ID", "envios-client");
  vi.stubEnv("OLIST_ENVIOS_CLIENT_SECRET", "envios-secret");
  const verifier = "a".repeat(64);
  const authorization = olistAuthorizationUrl("state", verifier);
  expect(authorization.origin).toBe("https://accounts.olist.com");
  expect(authorization.searchParams.get("code_challenge")).toBe(
    createHash("sha256").update(verifier).digest("base64url"),
  );
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  expect(authorization.searchParams.get("redirect_uri")).toBe(
    "https://tracking.example.test/api/admin/olist/envios/callback",
  );
  expect(authorization.href).not.toContain("envios-secret");
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json({
        access_token: "synthetic",
        refresh_token: "refresh",
        expires_in: 14400,
      }),
    );
  await exchangeOlistToken(
    { code: "authorization-code", verifier },
    fetcher,
    true,
  );
  expect(fetcher.mock.calls[0][0]).toBe(
    "https://accounts.olist.com/realms/integration/protocol/openid-connect/token",
  );
  expect(
    (fetcher.mock.calls[0][1]?.body as URLSearchParams).get("code_verifier"),
  ).toBe(verifier);
});

const input = {
  trackingCode: "OBJECT-123",
  invoiceNumber: "1",
  invoiceSeries: "1",
  senderDocument: "11222333000181",
};
const collected = {
  id: "first",
  hash: "first-hash",
  tracking_code: input.trackingCode,
  carrier_status: "COLETADO",
  status: "collected",
  title: "Pacote coletado",
  datetime: "2026-12-01T14:00:00Z",
};
const delivered = {
  id: "second",
  hash: "second-hash",
  tracking_code: input.trackingCode,
  carrier_status: "ENTREGUE",
  status: "delivered",
  datetime: "2026-12-03T10:00:00-03:00",
  carrier_promissed_date: "2026-12-07",
};

it("takes the actual delivery time from the delivered event, independently of the forecast", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json([delivered, collected, delivered]));
  const adapter = new OlistEnviosAdapter(async () => "synthetic", fetcher);
  const result = await adapter.trackShipment(input);
  expect(fetcher.mock.calls[0][0]).toBe(
    "https://envios-api.olist.com/v1/trackings/OBJECT-123",
  );
  expect(result).toMatchObject({
    currentStatus: "DELIVERED",
    deliveredAt: "2026-12-03T13:00:00.000Z",
    estimatedDelivery: "2026-12-07T15:00:00.000Z",
    events: [
      { externalCode: "olist-envios:first-hash", status: "PICKED_UP" },
      { externalCode: "olist-envios:second-hash", status: "DELIVERED" },
    ],
  });
});

it("rejects events belonging to a different tracking code and never invents a timestamp", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json([{ ...delivered, tracking_code: "OTHER" }]),
    )
    .mockResolvedValueOnce(Response.json([{ ...delivered, datetime: null }]));
  const adapter = new OlistEnviosAdapter(async () => "synthetic", fetcher);
  await expect(adapter.trackShipment(input)).rejects.toThrow(
    "INVALID_OLIST_ENVIOS_RESPONSE",
  );
  await expect(adapter.trackShipment(input)).rejects.toThrow(
    "OLIST_ENVIOS_HISTORY_UNAVAILABLE",
  );
});
