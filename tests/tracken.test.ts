import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TrackenAdapter } from "../integrations/carriers/tracken";
const cnpj = "11222333000181";
const input = {
  invoiceNumber: "000123",
  invoiceSeries: "1",
  senderDocument: "",
};
beforeEach(() => {
  vi.stubEnv("TRACKEN_USERNAME", "loja");
  vi.stubEnv("TRACKEN_PASSWORD", "teste");
});
afterEach(() => {
  vi.unstubAllEnvs();
});
it("consulta a NF, ordena eventos e descarta dados pessoais", async () => {
  const fetcher = vi.fn(async () =>
    Response.json([
      {
        status: "Entregue",
        data: "17/12/2026",
        hora: "10:15:00",
        recebedor: "Pessoa",
        documento: "123",
      },
      { status: "Em trânsito", data: "2026-12-16" },
    ]),
  );
  const result = await new TrackenAdapter(cnpj, fetcher).trackShipment(input);
  expect(fetcher).toHaveBeenCalledWith(
    "https://tracken.app.br/tracken/api/pedido/historico?notafiscal=000123",
    expect.objectContaining({
      method: "GET",
      headers: expect.objectContaining({
        Authorization: "Basic bG9qYTp0ZXN0ZQ==",
        cpfcnpjtransportadora: cnpj,
      }),
    }),
  );
  expect(result.currentStatus).toBe("DELIVERED");
  expect(result.deliveredAt).toBe("2026-12-17T13:15:00.000Z");
  expect(result.events[1]).not.toHaveProperty("recebedor");
  expect(result.events[1]).not.toHaveProperty("documento");
});
it.each([
  [401, "AUTH_FAILED"],
  [403, "AUTH_FAILED"],
  [404, "NOT_FOUND"],
] as const)("trata HTTP %i", async (status, code) => {
  await expect(
    new TrackenAdapter(
      cnpj,
      async () => new Response(null, { status }),
    ).trackShipment(input),
  ).rejects.toMatchObject({ code });
});
it("bloqueia consulta sem filial", async () => {
  const fetcher = vi.fn();
  await expect(
    new TrackenAdapter(null, fetcher).trackShipment(input),
  ).rejects.toMatchObject({ code: "TRACKEN_CNPJ_REQUIRED" });
  expect(fetcher).not.toHaveBeenCalled();
});
it("rejeita histórico inválido e distingue entrega frustrada", () => {
  const adapter = new TrackenAdapter(cnpj);
  expect(() => adapter.normalizeEvents([])).toThrow("NOT_FOUND");
  expect(() =>
    adapter.normalizeEvents([{ data: "31/02/2026", status: "Entregue" }]),
  ).toThrow("INVALID_TRACKEN_RESPONSE");
  expect(
    adapter.normalizeEvents([{ data: "01/02/2026", status: "Não entregue" }])[0]
      .status,
  ).toBe("EXCEPTION");
});
