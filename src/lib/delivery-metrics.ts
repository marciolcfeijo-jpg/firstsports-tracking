import { terminalStatuses } from "./status";

export const deliveryAttentionLabels = {
  open: "Em aberto",
  late: "Em atraso",
  exception: "Em ocorrência",
  "no-forecast": "Sem previsão",
  stalled: "Sem movimentação",
} as const;

export function deliveryAttention(value: string | null | undefined) {
  return value && Object.hasOwn(deliveryAttentionLabels, value)
    ? (value as keyof typeof deliveryAttentionLabels)
    : null;
}

type ShipmentMetricInput = {
  status: string;
  deliveredAt: Date | string | null;
  estimatedDelivery: Date | string | null;
  carrierId: string;
  lastSyncError?: string | null;
};
const formatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function localDay(value: Date | string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value))
    return date.toISOString().slice(0, 10) === value ? value : null;
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}
export function startOfDeliveryDay(now: Date) {
  const day = localDay(now)!;
  const midnight = Date.parse(day + "T00:00:00Z");
  // Find the first instant on the São Paulo calendar day, including historic DST changes.
  let earlier = midnight - 12 * 60 * 60 * 1000;
  let later = midnight + 12 * 60 * 60 * 1000;
  while (later - earlier > 1) {
    const middle = Math.floor((earlier + later) / 2);
    if (localDay(new Date(middle))! < day) earlier = middle;
    else later = middle;
  }
  return new Date(later);
}

export const deliveryTimingLabels = {
  early: "Antes do prazo",
  onDay: "No dia previsto",
  after: "Depois do prazo",
  unclassified: "Sem comparação de prazo",
} as const;

export function deliveryTiming(
  shipment: Pick<ShipmentMetricInput, "deliveredAt" | "estimatedDelivery">,
): keyof typeof deliveryTimingLabels {
  const delivered = localDay(shipment.deliveredAt);
  const forecast = localDay(shipment.estimatedDelivery);
  if (!delivered || !forecast) return "unclassified";
  if (delivered < forecast) return "early";
  return delivered === forecast ? "onDay" : "after";
}

export function deliveryMetrics(
  shipments: ShipmentMetricInput[],
  now = new Date(),
) {
  const counts = {
    total: shipments.length,
    open: 0,
    delivered: 0,
    closedOther: 0,
    early: 0,
    onDay: 0,
    after: 0,
    unclassified: 0,
    overdue: 0,
    exceptions: 0,
    withoutForecast: 0,
  };
  const failedCarriers = new Set<string>();
  const today = localDay(now)!;
  for (const shipment of shipments) {
    if (shipment.lastSyncError) failedCarriers.add(shipment.carrierId);
    if (shipment.status === "DELIVERED") {
      counts.delivered++;
      counts[deliveryTiming(shipment)]++;
    } else if (terminalStatuses.some((status) => status === shipment.status)) {
      counts.closedOther++;
    } else {
      counts.open++;
      const forecast = localDay(shipment.estimatedDelivery);
      if (!forecast) counts.withoutForecast++;
      else if (forecast < today) counts.overdue++;
      if (shipment.status === "EXCEPTION") counts.exceptions++;
    }
  }
  const comparable = counts.early + counts.onDay + counts.after;
  return {
    ...counts,
    comparable,
    failedCarriers: failedCarriers.size,
    onTimeRate: comparable
      ? ((counts.early + counts.onDay) / comparable) * 100
      : null,
  };
}
export type DeliveryMetrics = ReturnType<typeof deliveryMetrics>;
