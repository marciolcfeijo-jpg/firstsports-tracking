import { it, expect, vi } from "vitest";
import { syncDue } from "../src/lib/sync";
const findMany = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/db", () => ({
  db: {
    shipment: { findMany },
    carrier: { findUnique: async () => ({ enabled: true }) },
    importRow: { updateMany: vi.fn() },
    rateLimit: { deleteMany: vi.fn() },
  },
}));
it("separa Correios de Olist Envios e limita cada fila a 100 tentativas", async () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({
    id: String(i),
    carrier: { code: "OLIST" },
    olistEnvios: false,
    olistTrackingCode: "AA123456789BR",
    nextSyncAt: new Date(),
    issuedAt: new Date(),
  }));
  const labels = rows.map((row) => ({
    ...row,
    id: "label" + row.id,
    olistEnvios: true,
  }));
  findMany
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce(rows)
    .mockResolvedValueOnce(labels);
  for (const carrier of ["CORREIOS", "OLIST"]) {
    const seen: string[] = [];
    const result = await syncDue(
      async (id) => {
        seen.push(id);
        return { ok: false };
      },
      { carrier, maxBatches: 10 },
    );
    expect(result.processed).toBe(100);
    expect(seen).toEqual(
      (carrier === "OLIST" ? labels : rows).slice(0, 100).map((row) => row.id),
    );
  }
});
