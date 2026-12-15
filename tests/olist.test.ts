import { afterEach, expect, it, vi } from "vitest";
import {
  findOlistOrderByNumber,
  getOlistOrder,
  formatOlistOrderDate,
  listFilteredOlistOrders,
  listOlistOrders,
  olistTrackingUrl,
  olistShipmentData,
  olistOrderStatus,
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

it("looks up the displayed order number before fetching details by internal ID", async () => {
  const order = {
    id: 73142,
    numeroPedido: 29009,
    situacao: 6,
    dataEnvio: "2026-12-01 08:23:04",
  };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ itens: [order], paginacao: { total: 1 } }),
    )
    .mockResolvedValueOnce(Response.json(order));

  await expect(
    findOlistOrderByNumber(29009, fetcher, "synthetic-token"),
  ).resolves.toEqual(order);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "https://api.tiny.com.br/public-api/v3/pedidos?numero=29009&offset=0&limit=20",
    "https://api.tiny.com.br/public-api/v3/pedidos/73142",
  ]);
  expect(olistOrderStatus(order.situacao)).toBe("Entregue");
});

it("rejects ambiguous matches without fetching details", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      itens: [
        { id: 1, numeroPedido: 29009 },
        { id: 2, numeroPedido: 29009 },
      ],
      paginacao: { total: 2 },
    }),
  );
  await expect(
    findOlistOrderByNumber(29009, fetcher, "synthetic-token"),
  ).rejects.toThrow("AMBIGUOUS_OLIST_ORDER_NUMBER");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("combines API date and status filters with name filters and keeps pagination", async () => {
  const match = {
    id: 7,
    numeroPedido: 23,
    situacao: 0,
    dataCriacao: "2026-12-10",
    ecommerce: { nome: "Loja própria" },
    transportador: { nome: "Olist Envios J&T Express" },
  };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      itens: [
        match,
        { ...match, id: 8, ecommerce: { nome: "Shopee" } },
        { ...match, id: 9, transportador: { nome: "Correios" } },
      ],
      paginacao: { total: 220 },
    }),
  );

  await expect(
    listFilteredOlistOrders(
      100,
      {
        canal: "loja propria",
        transportadora: "j&t",
        situacao: "0",
        dataInicial: "2026-12-01",
        dataFinal: "2026-12-14",
      },
      fetcher,
      "synthetic",
    ),
  ).resolves.toEqual({
    items: [match],
    pageSize: 100,
    hasNext: true,
  });
  const url = new URL(fetcher.mock.calls[0][0] as string);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    offset: "100",
    limit: "100",
    situacao: "0",
    dataInicial: "2026-12-01",
    dataFinal: "2026-12-14",
  });
});

it("validates the date range before consulting Olist and displays the order date", async () => {
  const fetcher = vi.fn<typeof fetch>();
  await expect(
    listFilteredOlistOrders(
      0,
      {
        dataInicial: "2026-12-15",
        dataFinal: "2026-12-14",
      },
      fetcher,
      "synthetic",
    ),
  ).rejects.toThrow("INVALID_OLIST_DATE_RANGE");
  expect(fetcher).not.toHaveBeenCalled();
  expect(formatOlistOrderDate("2026-12-14T18:30:00-03:00")).toBe("14/12/2026");
  expect(formatOlistOrderDate("0000-00-00")).toBe("—");
});
