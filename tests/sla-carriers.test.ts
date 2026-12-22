import { expect, it, vi } from "vitest";
import { orderSlaReport, slaFilters } from "../src/lib/order-sla-report";
const findMany = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/db", () => ({
  db: {
    order: { findMany },
    auditLog: {
      findMany: async () => [{ entityId: "order", snapshot: { events: [] } }],
    },
  },
}));
it("aceita nenhuma, uma ou várias transportadoras sem duplicar", () => {
  expect(slaFilters({}).carrierIds).toEqual([]);
  expect(slaFilters({ transportadora: "a" }).carrierIds).toEqual(["a"]);
  expect(
    slaFilters({ transportadora: ["a", "b", "a", ""] }).carrierIds,
  ).toEqual(["a", "b"]);
});
it("combina vendedor e transportadoras e exibe só as remessas selecionadas", async () => {
  findMany
    .mockResolvedValueOnce([
      {
        id: "order",
        customer: { name: "Cliente" },
        shipments: ["a", "b", "c"].map((carrierId) => ({
          id: carrierId,
          carrierId,
          carrier: { name: carrierId },
          sellerId: "seller",
          status: "IN_TRANSIT",
          destinationState: carrierId === "c" ? "RJ" : "SP",
          invoices: [{ number: "1" }],
        })),
      },
    ])
    .mockResolvedValue([]);
  const report = await orderSlaReport(
    slaFilters({
      transportadora: ["a", "b"],
      vendedor: "seller",
      entrega: "todos",
    }),
    { state: "SP", page: 1 },
  );
  expect(findMany.mock.calls[0][0].where.AND[0].shipments.some).toMatchObject({
    carrierId: { in: ["a", "b"] },
    status: { not: "CANCELLED" },
    OR: [{ sellerId: "seller" }, { sellerId: null }],
  });
  expect(report.brazil.orders).toBe(1);
  expect(report.shipmentDetails.map((item) => item.carrier)).toEqual([
    "a",
    "b",
  ]);
});
