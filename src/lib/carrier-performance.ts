import { deliveryMetrics, localDay } from "./delivery-metrics";
import { olistPostalCode } from "./olist-postal";

type Shipment = Parameters<typeof deliveryMetrics>[0][number] &
  Parameters<typeof olistPostalCode>[0] & {
    carrier: { code: string; name: string };
    order?: { issuedAt: Date | null };
    olistOrderDate?: Date | null;
    olistCarrierName: string | null;
  };

function identify(s: Shipment) {
  if (s.carrier.code !== "OLIST") {
    if (s.carrier.code === "CORREIOS") return { name: "Correios" };
    if (s.carrier.code === "TM") return { name: "TM" };
    return { name: s.carrier.name };
  }
  const raw = s.olistCarrierName
    ?.trim()
    .replace(/^olist\s+envios\b[\s:–-]*/i, "")
    .trim();
  const key =
    raw
      ?.normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase() ?? "";
  if (/\bCORREIOS\b/.test(key)) {
    const service = key.match(/\b(PAC|SEDEX)\b/)?.[1];
    return { name: "Correios", service };
  }
  if (/\bJ\s*&\s*T\b/.test(key)) return { name: "J&T Express" };
  if (/^E\.?\s*M\.?\s+TRANSPORTE E LOGISTICA\b/.test(key) || key === "TM")
    return { name: "TM" };
  if (raw && key !== "OLIST") return { name: raw };
  if (olistPostalCode(s)) return { name: "Correios" };
  return { name: "Olist · transportadora não identificada" };
}

function metricsFor(items: Shipment[], now: Date) {
  let total = 0,
    leadCount = 0;
  for (const s of items) {
    if (s.status !== "DELIVERED") continue;
    const start = (s.olistOrderDate ?? s.order?.issuedAt)
      ?.toISOString()
      .slice(0, 10);
    const end = localDay(s.deliveredAt);
    if (!start || !end || end < start) continue;
    total += (Date.parse(end) - Date.parse(start)) / 86400000;
    leadCount++;
  }
  return {
    ...deliveryMetrics(items, now),
    leadCount,
    leadDays: leadCount ? total / leadCount : null,
  };
}

export function carrierPerformance(shipments: Shipment[], now = new Date()) {
  const groups = new Map<
    string,
    { name: string; items: Shipment[]; services: Map<string, Shipment[]> }
  >();
  for (const shipment of shipments) {
    const { name, service } = identify(shipment);
    const key = name.toLocaleUpperCase("pt-BR");
    const group = groups.get(key) ?? {
      name,
      items: [] as Shipment[],
      services: new Map<string, Shipment[]>(),
    };
    group.items.push(shipment);
    if (name === "Correios") {
      const label = service ?? "Serviço não informado";
      const items = group.services.get(label) ?? [];
      items.push(shipment);
      group.services.set(label, items);
    }
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        b.items.length - a.items.length ||
        a.name.localeCompare(b.name, "pt-BR"),
    )
    .map(({ name, items, services }) => ({
      name,
      metrics: metricsFor(items, now),
      services:
        services.size === 1 && services.has("Serviço não informado")
          ? []
          : [...services]
              .map(([name, list]) => ({
                name,
                metrics: metricsFor(list, now),
              }))
              .sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
    }));
}
