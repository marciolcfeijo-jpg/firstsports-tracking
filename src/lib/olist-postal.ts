// Imported shipments retain OLIST as their source. Explicit Olist Envios
// labels take precedence even when the last mile uses a postal code.
export function olistPostalCode(shipment: {
  carrier: { code: string };
  olistEnvios: boolean;
  olistTrackingCode: string | null;
}) {
  if (shipment.carrier.code !== "OLIST" || shipment.olistEnvios) return;
  const code = shipment.olistTrackingCode?.trim().toUpperCase();
  if (code && /^[A-Z]{2}\d{9}BR$/.test(code)) return code;
}
