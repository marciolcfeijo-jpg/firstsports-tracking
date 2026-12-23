import { expect, it } from "vitest";
import { diagnose } from "../src/lib/missing-comparison";
const base = {
  estimatedDelivery: null,
  deliveredAt: null,
  lastSyncedAt: null,
  lastSyncError: null,
  syncLogs: [],
};
it("separa datas ausentes da situação da consulta", () => {
  expect(diagnose(base)).toEqual({ missing: "both", sync: "never" });
  expect(
    diagnose({
      ...base,
      estimatedDelivery: new Date(),
      syncLogs: [{ success: true }],
    }),
  ).toEqual({ missing: "delivery", sync: "synced" });
  expect(
    diagnose({
      ...base,
      deliveredAt: new Date(),
      lastSyncedAt: new Date(),
      syncLogs: [{ success: false }],
    }),
  ).toEqual({ missing: "forecast", sync: "failed" });
  expect(diagnose({ ...base, lastSyncError: "NOT_FOUND" }).sync).toBe("failed");
});
