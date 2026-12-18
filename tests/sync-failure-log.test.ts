import { CorreiosAdapter } from "../integrations/carriers/correios";
import { OlistEnviosAdapter } from "../integrations/carriers/olist-envios";
import { expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  postal: vi.fn(),
  events: vi.fn(),
  save: vi.fn(),
  updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  shipment: vi.fn().mockResolvedValue({
    id: "s",
    carrierId: "c",
    syncFailures: 0,
    carrier: { code: "ALFA", enabled: true },
    order: { number: "synthetic" },
    issuedAt: new Date("2026-10-01T15:00:00Z"),
    invoices: [{ number: "123", series: "1" }],
    senderDocument: "synthetic",
  }),
  audit: vi.fn().mockResolvedValue({}),
  log: vi.fn().mockResolvedValue({}),
}));
vi.mock("../src/lib/db", () => ({
  db: {
    shipment: {
      updateMany: mock.updateMany,
      findUniqueOrThrow: mock.shipment,
      update: vi.fn().mockResolvedValue({}),
    },
    carrier: { updateMany: mock.updateMany, findUnique: mock.postal },
    auditLog: { create: mock.audit },
    syncLog: { create: mock.log },
    $transaction: async (
      operations: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>),
    ) =>
      typeof operations === "function"
        ? operations({
            trackingEvent: { createMany: mock.events },
            shipment: { update: mock.save },
            syncLog: { create: mock.log },
          })
        : Promise.all(operations),
  },
}));
import { syncShipment } from "../src/lib/sync";
import { CarrierError } from "../integrations/carriers/types";
it("persists the original carrier diagnostic before saving the failed attempt", async () => {
  const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const responseDiagnostics = {
      carrier: "ALFA" as const,
      format: "json" as const,
      issues: [
        { field: "dadosCte", code: "invalid_type", receivedType: "array" },
      ],
    };
    const result = await syncShipment("s", {
      validateConfiguration: () => ({ valid: true }),
      trackShipment: async () => {
        throw new CarrierError(
          "INVALID_ALFA_RESPONSE",
          false,
          responseDiagnostics,
        );
      },
      normalizeEvents: () => [],
      healthCheck: async () => ({ ok: true }),
    });
    expect(result).toMatchObject({
      ok: false,
      code: "INVALID_ALFA_RESPONSE",
      responseDiagnostics,
    });
    expect(mock.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          entityId: "s",
          action: "SYNC_DIAGNOSTIC",
          snapshot: expect.objectContaining({
            phase: "carrier_request",
            response: responseDiagnostics,
          }),
        }),
      }),
    );
    expect(mock.log).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          success: false,
          code: "INVALID_ALFA_RESPONSE",
        }),
      }),
    );
  } finally {
    consoleSpy.mockRestore();
  }
});

it.each([
  ["AA123456789BR", true],
  ["123456789012", true],
  ["OUTRA-123", false],
])(
  "queries Olist Envios for Olist tracking code %s when postal routing does not apply",
  async (code, olistEnvios) => {
    mock.shipment.mockResolvedValueOnce({
      ...(await mock.shipment()),
      carrier: { code: "OLIST", enabled: true },
      olistTrackingCode: code,
      olistEnvios,
      status: "DELIVERED",
      deliveredAt: null,
    });
    const config = vi
      .spyOn(OlistEnviosAdapter.prototype, "validateConfiguration")
      .mockReturnValue({ valid: true });
    const track = vi
      .spyOn(OlistEnviosAdapter.prototype, "trackShipment")
      .mockRejectedValue(
        new CarrierError("OLIST_ENVIOS_HISTORY_UNAVAILABLE", true),
      );
    try {
      const result = await syncShipment("s");
      expect(track).toHaveBeenCalledWith(
        expect.objectContaining({ trackingCode: code }),
      );
      expect(result.code).toBe("OLIST_ENVIOS_HISTORY_UNAVAILABLE");
    } finally {
      config.mockRestore();
      track.mockRestore();
    }
  },
);

it.each([true, false])(
  "routes external SEDEX to Correios only when enabled (%s)",
  async (enabled) => {
    const code = "AA123456789BR";
    const deliveredAt = "2026-10-02T13:50:19Z";
    mock.shipment.mockResolvedValueOnce({
      ...(await mock.shipment()),
      carrier: { code: "OLIST", enabled: true },
      olistTrackingCode: code,
      olistEnvios: false,
      status: "DELIVERED",
      deliveredAt: null,
    });
    mock.postal.mockResolvedValueOnce({ id: "postal", enabled });
    const config = vi
      .spyOn(CorreiosAdapter.prototype, "validateConfiguration")
      .mockReturnValue({ valid: true });
    const track = vi
      .spyOn(CorreiosAdapter.prototype, "trackShipment")
      .mockResolvedValue({
        carrier: "CORREIOS",
        trackingNumber: code,
        currentStatus: "DELIVERED",
        deliveredAt,
        events: [
          {
            status: "DELIVERED",
            description: "Entregue",
            occurredAt: deliveredAt,
          },
        ],
      });
    try {
      const result = await syncShipment("s");
      expect(mock.postal).toHaveBeenCalledWith(
        expect.objectContaining({ where: { code: "CORREIOS" } }),
      );
      if (!enabled) {
        expect(result.code).toBe("CORREIOS_DISABLED");
        expect(track).not.toHaveBeenCalled();
        return;
      }
      expect(result.ok).toBe(true);
      expect(track).toHaveBeenCalledWith(
        expect.objectContaining({ trackingCode: code }),
      );
      expect(mock.events).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [
            expect.objectContaining({
              status: "DELIVERED",
              occurredAt: new Date(deliveredAt),
            }),
          ],
        }),
      );
      expect(mock.save).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            deliveredAt: new Date(deliveredAt),
            lastSyncError: null,
          }),
        }),
      );
    } finally {
      config.mockRestore();
      track.mockRestore();
    }
  },
);

it.each(["recovered", "invalid", "auth"])(
  "bounds ALFA retries and saves only one final bulk result (%s)",
  async (scenario) => {
    vi.useFakeTimers();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mock.log.mockClear();
    mock.save.mockClear();
    const track = vi
      .fn()
      .mockRejectedValue(new CarrierError("INVALID_ALFA_RESPONSE", false));
    if (scenario === "auth")
      track.mockRejectedValueOnce(new CarrierError("AUTH_FAILED", false));
    if (scenario === "recovered")
      track
        .mockRejectedValueOnce(new CarrierError("INVALID_ALFA_RESPONSE", false))
        .mockResolvedValueOnce({
          carrier: "ALFA",
          currentStatus: "IN_TRANSIT",
          events: [],
        });
    try {
      const pending = syncShipment(
        "s",
        {
          validateConfiguration: () => ({ valid: true }),
          trackShipment: track,
          normalizeEvents: () => [],
          healthCheck: async () => ({ ok: true }),
        },
        undefined,
        new Date(),
        undefined,
        undefined,
        "bulk",
      );
      await vi.advanceTimersByTimeAsync(1999);
      expect(track).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;
      expect(track).toHaveBeenCalledTimes(scenario === "auth" ? 1 : 2);
      if (scenario !== "auth")
        expect(track.mock.calls[1]).toEqual(track.mock.calls[0]);
      expect(result.ok).toBe(scenario === "recovered");
      expect(mock.log).toHaveBeenCalledTimes(1);
      expect(mock.save).toHaveBeenCalledTimes(scenario === "recovered" ? 1 : 0);
    } finally {
      vi.useRealTimers();
      spy.mockRestore();
    }
  },
);
