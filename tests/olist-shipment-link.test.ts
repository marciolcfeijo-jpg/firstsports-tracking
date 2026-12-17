import { beforeEach, expect, it, vi } from "vitest";
import { CarrierError } from "../integrations/carriers/types";
import {
  importSelectedOlistShipments,
  linkOlistShipment,
} from "../src/app/admin/(protected)/pedidos/olist/actions";

const mocks = vi.hoisted(() => ({
  getOlistOrder: vi.fn(),
  findInvoice: vi.fn(),
  findImported: vi.fn(),
  updateShipment: vi.fn(),
  audit: vi.fn(),
  carrier: vi.fn(),
  createShipment: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(async () => ({ id: "admin" })),
}));
vi.mock("@/lib/security", () => ({
  rateLimit: vi.fn(),
  HttpError: class extends Error {},
}));
vi.mock("@/lib/shipments", () => ({ createShipment: mocks.createShipment }));
vi.mock("@/lib/olist-connection", () => ({ olistAccessToken: vi.fn() }));
vi.mock("@/lib/olist", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/olist")>()),
  getOlistOrder: mocks.getOlistOrder,
}));
vi.mock("@/lib/db", () => ({
  db: {
    shipment: { findMany: mocks.findImported },
    $transaction: (run: (tx: unknown) => unknown) =>
      run({
        shipmentInvoice: { findUnique: mocks.findInvoice },
        shipment: { updateMany: mocks.updateShipment },
        auditLog: { create: mocks.audit },
        carrier: { upsert: mocks.carrier },
      }),
  },
}));

const key = "1".repeat(44);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.findImported.mockResolvedValue([]);
  mocks.getOlistOrder.mockResolvedValue({
    id: 7,
    notaFiscal: { chaveAcesso: key },
    transportador: { urlRastreamento: "https://tracking.example.test/" },
  });
  mocks.findInvoice.mockResolvedValue({ shipmentId: "existing-shipment" });
  mocks.updateShipment.mockResolvedValue({ count: 1 });
});

function link(create = false) {
  const form = new FormData();
  form.set("pedido", "7");
  if (create) form.set("cadastrar", "sim");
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

it("registers an absent invoice for public lookup only when the admin requests it", async () => {
  const fiscalKey =
    "352611" + "11222333000181" + "55" + "001" + "000000123" + "1900000001";
  mocks.getOlistOrder.mockResolvedValue({
    id: 7,
    numeroPedido: 321,
    situacao: 6,
    notaFiscal: {
      chaveAcesso: fiscalKey,
      numero: "000123",
      serie: "1",
      dataEmissao: "30/11/2026",
    },
    enderecoEntrega: {
      cpfCnpj: "529.982.247-25",
      nomeDestinatario: "Destinatário",
      municipio: "São Paulo",
      uf: "SP",
    },
    transportador: { urlRastreamento: "https://tracking.example.test/" },
  });
  mocks.findInvoice.mockResolvedValue(null);
  mocks.createShipment.mockResolvedValue({
    id: "new-shipment",
    duplicate: false,
  });

  await link(true);

  expect(mocks.createShipment).toHaveBeenCalledWith(
    expect.objectContaining({
      numero_pedido: "321",
      numero_nf: "123",
      serie_nf: "1",
      cpf_cnpj_destinatario: "52998224725",
      data_emissao: "2026-11-30",
      chave_acesso_nf: fiscalKey,
    }),
    "admin",
    expect.anything(),
    undefined,
    "olist",
  );
  expect(mocks.updateShipment).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        status: "DELIVERED",
        olistTrackingUrl: "https://tracking.example.test/",
      }),
    }),
  );
  expect(mocks.redirect).toHaveBeenCalledWith(
    "/admin/pedidos/olist?pedido=7&vinculo=cadastrada",
  );
});

it("processes selected orders once, skipping cancelled orders and reporting missing keys", async () => {
  mocks.getOlistOrder
    .mockResolvedValueOnce({ id: 7, notaFiscal: { chaveAcesso: key } })
    .mockResolvedValueOnce({
      id: 8,
      situacao: 2,
      notaFiscal: { chaveAcesso: key },
    })
    .mockResolvedValueOnce({ id: 9 });
  await expect(
    importSelectedOlistShipments([7, 7, 8, 9]),
  ).resolves.toMatchObject({
    results: [
      { id: 7, status: "ok" },
      { id: 8, status: "cancelado" },
      { id: 9, status: "sem-chave" },
    ],
  });
  expect(mocks.getOlistOrder).toHaveBeenCalledTimes(3);
  expect(mocks.updateShipment).toHaveBeenCalledTimes(1);
});

it("returns finished results and leaves the remaining selection pending when rate limited", async () => {
  mocks.getOlistOrder
    .mockResolvedValueOnce({ id: 7, notaFiscal: { chaveAcesso: key } })
    .mockRejectedValueOnce(new CarrierError("RATE_LIMITED", true));
  await expect(importSelectedOlistShipments([7, 8, 9])).resolves.toMatchObject({
    results: [{ id: 7, status: "ok" }],
    message: expect.stringContaining("Aguarde"),
  });
  expect(mocks.getOlistOrder).toHaveBeenCalledTimes(2);
});

it("skips a shipment already linked in the database without calling Olist or writing again", async () => {
  mocks.findImported.mockResolvedValue([{ olistOrderId: "7" }]);
  await expect(importSelectedOlistShipments([7])).resolves.toMatchObject({
    results: [{ id: 7, status: "ja-importada" }],
  });
  expect(mocks.findImported).toHaveBeenCalledWith({
    where: { olistOrderId: { in: ["7"] } },
    select: { olistOrderId: true },
  });
  expect(mocks.getOlistOrder).not.toHaveBeenCalled();
  expect(mocks.updateShipment).not.toHaveBeenCalled();
});

it("fills only missing Olist forecasts for a linked SEDEX order", async () => {
  mocks.getOlistOrder.mockResolvedValue({
    id: 7,
    notaFiscal: { chaveAcesso: key },
    dataPrevista: "2026-11-20",
    transportador: {
      nome: "FIRST - CORREIOS - SEDEX",
      codigoRastreamento: "AA123456789BR",
    },
  });
  await link();
  expect(mocks.updateShipment).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        olistEnvios: false,
        olistTrackingCode: "AA123456789BR",
      }),
    }),
  );
  expect(mocks.updateShipment).toHaveBeenCalledWith({
    where: {
      id: "existing-shipment",
      carrier: { code: "OLIST" },
      estimatedDelivery: null,
    },
    data: { estimatedDelivery: new Date("2026-11-20T15:00:00Z") },
  });
});
