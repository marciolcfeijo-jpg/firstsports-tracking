import { beforeEach, expect, it, vi } from "vitest";
import { linkOlistShipment } from "../src/app/admin/(protected)/pedidos/olist/actions";

const mocks = vi.hoisted(() => ({
  getOlistOrder: vi.fn(),
  findInvoice: vi.fn(),
  updateShipment: vi.fn(),
  audit: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(async () => ({ id: "admin" })),
}));
vi.mock("@/lib/security", () => ({ rateLimit: vi.fn() }));
vi.mock("@/lib/olist-connection", () => ({ olistAccessToken: vi.fn() }));
vi.mock("@/lib/olist", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/olist")>()),
  getOlistOrder: mocks.getOlistOrder,
}));
vi.mock("@/lib/db", () => ({
  db: {
    $transaction: (run: (tx: unknown) => unknown) =>
      run({
        shipmentInvoice: { findUnique: mocks.findInvoice },
        shipment: { updateMany: mocks.updateShipment },
        auditLog: { create: mocks.audit },
      }),
  },
}));

const key = "1".repeat(44);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.getOlistOrder.mockResolvedValue({
    id: 7,
    notaFiscal: { chaveAcesso: key },
    transportador: { urlRastreamento: "https://tracking.example.test/" },
  });
  mocks.findInvoice.mockResolvedValue({ shipmentId: "existing-shipment" });
  mocks.updateShipment.mockResolvedValue({ count: 1 });
});

function link() {
  const form = new FormData();
  form.set("pedido", "7");
  return linkOlistShipment(form);
}

it("updates only the Olist fields on the existing shipment matched by the exact key", async () => {
  await link();
  expect(mocks.findInvoice).toHaveBeenCalledWith({
    where: { accessKey: key },
    select: { shipmentId: true },
  });
  expect(mocks.updateShipment).toHaveBeenCalledWith({
    where: {
      id: "existing-shipment",
      invoices: { some: { accessKey: key } },
      OR: [{ olistOrderId: null }, { olistOrderId: "7" }],
    },
    data: {
      olistOrderId: "7",
      olistSalesChannel: undefined,
      olistTrackingCode: undefined,
      olistTrackingUrl: "https://tracking.example.test/",
    },
  });
  expect(mocks.redirect).toHaveBeenCalledWith(
    "/admin/pedidos/olist?pedido=7&vinculo=ok",
  );
});

it("avoids a write when the invoice is absent from the portal", async () => {
  mocks.findInvoice.mockResolvedValue(null);
  await link();
  expect(mocks.updateShipment).not.toHaveBeenCalled();
  expect(mocks.redirect).toHaveBeenCalledWith(
    "/admin/pedidos/olist?pedido=7&vinculo=sem-remessa",
  );
});
