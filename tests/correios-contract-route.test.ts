import { afterEach, expect, it, vi } from "vitest";
import { POST } from "../src/app/api/admin/shipments/[id]/contract-test/route";
import { CorreiosAdapter } from "../integrations/carriers/correios";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  shipment: vi.fn(),
  carrier: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.auth }));
vi.mock("@/lib/db", () => ({
  db: {
    shipment: { findUnique: mocks.shipment },
    carrier: { findUnique: mocks.carrier },
    auditLog: { create: mocks.audit },
  },
}));
vi.mock("@/lib/security", async (original) => ({
  ...(await original<typeof import("../src/lib/security")>()),
  rateLimit: vi.fn(),
}));
vi.mock("@prisma/client", async () => ({
  Prisma: await import("@prisma/client/runtime/library"),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
it.each([true, false])(
  "checks postal enablement (%s) and returns only the event count on success",
  async (enabled) => {
    mocks.auth.mockResolvedValue({ id: "admin" });
    mocks.shipment.mockResolvedValue({
      carrier: { code: "OLIST", enabled: true },
      olistEnvios: false,
      olistTrackingCode: "AA123456789BR",
    });
    mocks.carrier.mockResolvedValue({ enabled });
    const probe = vi
      .spyOn(CorreiosAdapter.prototype, "testContract")
      .mockResolvedValue({
        carrier: "CORREIOS",
        currentStatus: "IN_TRANSIT",
        events: [
          {
            occurredAt: "2026-01-01T00:00:00Z",
            status: "IN_TRANSIT",
            description: "PRIVATE",
          },
        ],
      });
    const result = await POST(
      new Request("http://localhost:3000/api/admin/shipments/s/contract-test", {
        method: "POST",
        headers: { origin: "http://localhost:3000" },
      }),
      { params: Promise.resolve({ id: "s" }) },
    );
    expect(mocks.auth).toHaveBeenCalledWith(["ADMIN"]);
    if (!enabled) {
      expect(result.status).toBe(422);
      expect(probe).not.toHaveBeenCalled();
      return;
    }
    expect(probe).toHaveBeenCalledWith("AA123456789BR");
    expect(await result.json()).toEqual({ events: 1 });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
  },
);
