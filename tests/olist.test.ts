import { afterEach, expect, it, vi } from "vitest";
import {
  getOlistOrder,
  listOlistOrders,
  olistTrackingUrl,
  olistShipmentData,
} from "../src/lib/olist";

afterEach(() => vi.unstubAllEnvs());

it("lists orders with a server-side token and drops unused customer data", async () => {
  vi.stubEnv("OLIST_API_TOKEN", "synthetic-token");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      itens: [{ id: 7, numeroPedido: 23, cliente: { nome: "Private" } }],
      paginacao: { total: 32 },
    }),
  );

  await expect(listOlistOrders(20, fetcher)).resolves.toEqual({
    itens: [{ id: 7, numeroPedido: 23 }],
    paginacao: { total: 32 },
  });
  expect(fetcher).toHaveBeenCalledWith(
    "https://api.tiny.com.br/public-api/v3/pedidos?offset=20&limit=20",
    expect.objectContaining({
      method: "GET",
      cache: "no-store",
      redirect: "error",
      headers: {
        Accept: "application/json",
        Authorization: "Bearer synthetic-token",
      },
    }),
  );
});

it("retains the documented invoice and tracking fields", async () => {
  vi.stubEnv("OLIST_API_TOKEN", "synthetic-token");
  const order = {
    id: 7,
    numeroPedido: 23,
    notaFiscal: { numero: "008", serie: "1", chaveAcesso: "1".repeat(44) },
    transportador: { codigoRastreamento: "SYNTHETIC" },
  };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(order));
  await expect(getOlistOrder(7, fetcher)).resolves.toEqual(order);
  expect(fetcher.mock.calls[0][0]).toBe(
    "https://api.tiny.com.br/public-api/v3/pedidos/7",
  );
});

it("requires a token and refuses an unexpected order ID", async () => {
  vi.stubEnv("OLIST_API_TOKEN", "");
  const fetcher = vi.fn<typeof fetch>();
  await expect(getOlistOrder(7, fetcher)).rejects.toThrow(
    "OLIST_TOKEN_MISSING",
  );
  expect(fetcher).not.toHaveBeenCalled();
  vi.stubEnv("OLIST_API_TOKEN", "synthetic-token");
  fetcher.mockResolvedValue(Response.json({ id: 8, numeroPedido: 23 }));
  await expect(getOlistOrder(7, fetcher)).rejects.toThrow(
    "INVALID_OLIST_RESPONSE",
  );
});

it("only turns HTTPS tracking URLs without credentials into links", () => {
  expect(olistTrackingUrl("https://tracking.example.test/?id=1")).toBe(
    "https://tracking.example.test/?id=1",
  );
  expect(olistTrackingUrl("javascript:alert(1)")).toBeUndefined();
  expect(
    olistTrackingUrl("https://user:pass@tracking.example.test/"),
  ).toBeUndefined();
});

it("prepares a link using the exact invoice key and preserves missing tracking data", () => {
  const order = {
    id: 7,
    numeroPedido: 23,
    ecommerce: { canalVenda: " Loja própria " },
    notaFiscal: { chaveAcesso: "1".repeat(44) },
    transportador: {
      codigoRastreamento: " OBJECT ",
      urlRastreamento: "http://unsafe.test",
    },
  };
  expect(olistShipmentData(order)).toEqual({
    accessKey: "1".repeat(44),
    olistOrderId: "7",
    olistSalesChannel: "Loja própria",
    olistTrackingCode: "OBJECT",
    olistTrackingUrl: undefined,
  });
  expect(
    olistShipmentData({ ...order, notaFiscal: { chaveAcesso: "123" } }),
  ).toBeNull();
});
