export const missingLabels = {
  forecast: "Sem previsão",
  delivery: "Sem data de entrega",
  both: "Sem as duas datas",
};
export const syncLabels = {
  never: "Sem tentativa registrada",
  failed: "Última tentativa com erro",
  synced: "Última consulta com sucesso",
};
export function diagnose(s: {
  estimatedDelivery: Date | null;
  deliveredAt: Date | null;
  lastSyncedAt: Date | null;
  lastSyncError: string | null;
  syncLogs: { success: boolean }[];
}) {
  const last = s.syncLogs[0];
  const missing = s.estimatedDelivery
    ? "delivery"
    : s.deliveredAt
      ? "forecast"
      : "both";
  const sync = last
    ? last.success
      ? "synced"
      : "failed"
    : s.lastSyncError
      ? "failed"
      : s.lastSyncedAt
        ? "synced"
        : "never";
  return { missing, sync } as const;
}
