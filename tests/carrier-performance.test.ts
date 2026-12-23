import { it, expect } from "vitest";
import { carrierPerformance } from "../src/lib/carrier-performance";
import { olistShipmentData } from "../src/lib/olist";
const shipment = {
  carrier: { code: "OLIST", name: "Olist" },
  carrierId: "1",
  olistEnvios: true,
  olistTrackingCode: null,
  olistCarrierName: null,
  status: "DELIVERED",
  deliveredAt: "2026-12-12T15:00:00Z",
  estimatedDelivery: "2026-12-12T15:00:00Z",
};
it("preserva o nome sem alterar o roteamento", () => {
  const fields = olistShipmentData({
    id: 1,
    numeroPedido: 3,
    notaFiscal: { chaveAcesso: "1".repeat(44) },
    transportador: { nome: "  Olist Envios  J&T Express " },
  });
  expect(fields).toMatchObject({
    olistCarrierName: "Olist Envios J&T Express",
    olistEnvios: true,
  });
});
it("separa os serviços e exclui datas ausentes da pontualidade sem duplicar remessas", () => {
  const groups = carrierPerformance([
    { ...shipment, olistCarrierName: "FIRST - CORREIOS - PAC" },
    {
      ...shipment,
      olistCarrierName: "FIRST - CORREIOS - SEDEX",
      deliveredAt: "2026-12-13T15:00:00Z",
    },
    {
      ...shipment,
      olistEnvios: false,
      olistTrackingCode: "AB123456789BR",
      estimatedDelivery: null,
    },
    {
      ...shipment,
      olistCarrierName: "Olist Envios J&T Express",
      status: "IN_TRANSIT",
    },
    { ...shipment, olistCarrierName: "E.M. TRANSPORTE E LOGISTICA LTDA" },
    { ...shipment, olistTrackingCode: "AB123456789BR" },
  ]);
  expect(groups[0].metrics).toMatchObject({
    total: 3,
    comparable: 2,
    unclassified: 1,
    onTimeRate: 50,
  });
  expect(groups[0].services.map((g) => g.name)).toEqual([
    "PAC",
    "SEDEX",
    "Serviço não informado",
  ]);
  expect(groups.reduce((sum, g) => sum + g.metrics.total, 0)).toBe(6);
  expect(groups.find((g) => g.name === "J&T Express")?.metrics).toMatchObject({
    open: 1,
    onTimeRate: null,
  });
  expect(groups.map((g) => g.name)).toContain("TM");
  expect(groups.map((g) => g.name)).toContain(
    "Olist · transportadora não identificada",
  );
});
it("mede do pedido até a entrega no calendário brasileiro sem exigir previsão", () => {
  const item = {
    ...shipment,
    olistCarrierName: "FIRST - CORREIOS - PAC",
    estimatedDelivery: null,
    olistOrderDate: new Date("2026-12-12"),
  };
  const [group] = carrierPerformance([
    { ...item, deliveredAt: "2026-12-13T01:00:00Z" },
    { ...item, deliveredAt: "2026-12-15T10:00:00Z" },
    { ...item, deliveredAt: "2026-12-11T10:00:00Z" },
    { ...item, deliveredAt: null },
    { ...item, status: "IN_TRANSIT" },
  ]);
  expect(group.metrics).toMatchObject({
    leadCount: 2,
    leadDays: 1.5,
    comparable: 0,
  });
  expect(group.services[0].metrics.leadDays).toBe(1.5);
});
it("usa a forma de envio explícita se a transportadora é genérica", () => {
  expect(
    olistShipmentData({
      id: 7,
      numeroPedido: 44,
      dataCriacao: "12/12/2026",
      notaFiscal: { chaveAcesso: "1".repeat(44) },
      transportador: {
        nome: "Olist Envios",
        formaEnvio: { nome: "J&T Express" },
      },
    }),
  ).toMatchObject({
    olistCarrierName: "J&T Express",
    olistOrderDate: new Date("2026-12-12"),
    olistEnvios: true,
  });
});
