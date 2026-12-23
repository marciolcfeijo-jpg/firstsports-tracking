import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  batch: {
    id: "pending",
    runId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    status: "PAUSED",
    cutoff: new Date(),
    total: 3,
    processed: 0,
    succeeded: 0,
    failed: 0,
    blockedCarriers: [] as string[],
    shipmentIds: [] as string[],
    errors: {} as Record<string, string>,
    leaseUntil: null as Date | null,
    leaseToken: null as string | null,
  },
  update: vi.fn(),
  find: vi.fn(),
  count: vi.fn(),
  audit: vi.fn(),
  shipmentUpdate: vi.fn(),
}));
vi.mock("../src/lib/sync", () => ({ syncShipment: vi.fn() }));
vi.mock("../src/lib/db", () => ({
  db: {
    $transaction: async (callback: (tx: unknown) => Promise<void>) =>
      callback({
        bulkSync: {
          upsert: async () => ({ ...mock.batch }),
          updateMany: mock.update,
        },
        shipment: { count: mock.count },
        auditLog: { create: mock.audit },
      }),
    bulkSync: {
      updateMany: mock.update,
      findUnique: async () => ({ ...mock.batch }),
      findUniqueOrThrow: async () => ({ ...mock.batch }),
    },
    shipment: {
      findFirst: mock.find,
      count: mock.count,
      updateMany: mock.shipmentUpdate,
    },
    auditLog: { create: mock.audit },
  },
}));
import {
  processBulkSync,
  finishBulkSync,
  retryBlockedCarriers,
  startBulkSync,
} from "../src/lib/bulk-sync";
beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(mock.batch, {
    status: "PAUSED",
    cutoff: new Date(),
    total: 3,
    processed: 0,
    succeeded: 0,
    failed: 0,
    blockedCarriers: [],
    shipmentIds: [],
    errors: {},
    leaseUntil: null,
    leaseToken: null,
  });
  mock.update.mockImplementation(
    async ({
      where,
      data,
    }: {
      where: { runId?: string };
      data: Record<string, unknown>;
    }) => {
      if (where.runId && where.runId !== mock.batch.runId) return { count: 0 };
      const changes = { ...data };
      for (const key of ["processed", "succeeded", "failed"] as const) {
        const change = changes[key];
        if (change && typeof change === "object" && "increment" in change)
          changes[key] = mock.batch[key] + Number(change.increment);
      }
      Object.assign(mock.batch, changes);
      return { count: 1 };
    },
  );
  mock.count.mockImplementation(
    async ({ where }: { where: { carrier: { code: { notIn: string[] } } } }) =>
      where.carrier.code.notIn.length ? 0 : 1,
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
it("pauses with blocked pending shipments instead of claiming that the entire queue is done", async () => {
  mock.find
    .mockResolvedValueOnce({ id: "old-alfa", carrier: { code: "ALFA" } })
    .mockResolvedValueOnce({
      id: "other-carrier",
      carrier: { code: "BRASPRESS" },
    })
    .mockResolvedValue(null);
  const run = vi.fn(async (id: string) =>
    id === "old-alfa" ? { ok: false, code: "AUTH_FAILED" } : { ok: true },
  );
  const summary = await processBulkSync(
    mock.batch.runId,
    "operator",
    run,
    async () => {},
  );
  expect(run.mock.calls.map((call) => call[0])).toEqual([
    "old-alfa",
    "other-carrier",
  ]);
  expect(summary).toMatchObject({
    status: "PAUSED",
    processed: 2,
    succeeded: 1,
    failed: 1,
    remaining: 1,
    eligible: 0,
    busy: false,
    errors: { ALFA: "AUTH_FAILED" },
  });
});
it("explicitly retries the same run without clearing counters or modifying shipment retry schedules", async () => {
  Object.assign(mock.batch, {
    processed: 90,
    succeeded: 10,
    failed: 80,
    blockedCarriers: ["ALFA"],
    errors: { ALFA: "INVALID_ALFA_RESPONSE" },
  });
  const summary = await retryBlockedCarriers(mock.batch.runId, "operator");
  expect(summary).toMatchObject({
    runId: mock.batch.runId,
    status: "PAUSED",
    processed: 90,
    succeeded: 10,
    failed: 80,
    errors: {},
  });
  expect(mock.batch.blockedCarriers).toEqual([]);
  expect(mock.shipmentUpdate).not.toHaveBeenCalled();
  expect(mock.find).not.toHaveBeenCalled();
  expect(mock.audit).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ action: "BULK_SYNC_RETRY_CARRIERS" }),
    }),
  );
});
it("does not unlock a different or busy run", async () => {
  mock.update.mockResolvedValue({ count: 0 });
  await expect(
    retryBlockedCarriers("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "operator"),
  ).rejects.toThrow("Não foi possível retestar");
  expect(mock.audit).not.toHaveBeenCalled();
  expect(mock.shipmentUpdate).not.toHaveBeenCalled();
});
it("yields before starting another carrier call when a slow request exhausted the chunk budget", async () => {
  vi.useFakeTimers();
  mock.find.mockResolvedValue({ id: "slow", carrier: { code: "ICARO" } });
  const run = vi.fn(async () => {
    vi.setSystemTime(Date.now() + 65000);
    return { ok: true };
  });
  const summary = await processBulkSync(
    mock.batch.runId,
    "operator",
    run,
    async () => {},
  );
  expect(run).toHaveBeenCalledTimes(1);
  expect(summary).toMatchObject({
    status: "ACTIVE",
    processed: 1,
    failed: 0,
    busy: false,
  });
  expect(mock.batch.leaseToken).toBeNull();
});
it("does not count a shipment leased by another process as a failure", async () => {
  mock.find.mockResolvedValue(null);
  const run = vi.fn(async () => ({ ok: true }));
  const summary = await processBulkSync(
    mock.batch.runId,
    "operator",
    run,
    async () => {},
  );
  expect(run).not.toHaveBeenCalled();
  expect(summary).toMatchObject({ status: "PAUSED", processed: 0, failed: 0 });
});
it("keeps selection scope and carrier circuit breakers in every query after resume and retry", async () => {
  mock.batch.shipmentIds = ["selected-one", "selected-two"];
  mock.batch.blockedCarriers = ["ALFA"];
  mock.find.mockResolvedValue(null);
  const run = vi.fn(async () => ({ ok: true }));
  const summary = await processBulkSync(
    mock.batch.runId,
    "operator",
    run,
    async () => {},
  );
  expect(summary?.selectedCount).toBe(2);
  expect(mock.find).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        AND: expect.arrayContaining([
          expect.objectContaining({
            id: { in: mock.batch.shipmentIds },
            nextSyncAt: { lte: mock.batch.cutoff },
            carrier: { enabled: true, code: { notIn: ["ALFA"] } },
          }),
        ]),
      },
    }),
  );
  for (const [query] of mock.count.mock.calls)
    expect(query.where.id).toEqual({ in: mock.batch.shipmentIds });
  await retryBlockedCarriers(mock.batch.runId, "operator");
  expect(mock.batch.shipmentIds).toEqual(["selected-one", "selected-two"]);
  expect(mock.shipmentUpdate).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});
it("stores a deduplicated selection and counts only eligible selected shipments", async () => {
  mock.batch.status = "DONE";
  await startBulkSync("operator", ["two", "one", "two"]);
  expect(mock.batch.shipmentIds).toEqual(["one", "two"]);
  expect(mock.count).toHaveBeenCalledWith({
    where: expect.objectContaining({
      id: { in: ["one", "two"] },
      AND: [
        {
          OR: [
            { status: { notIn: ["DELIVERED", "RETURNED", "CANCELLED"] } },
            {
              carrier: { code: "OLIST" },
              status: "DELIVERED",
              deliveredAt: null,
            },
          ],
        },
      ],
      nextSyncAt: { lte: expect.any(Date) },
      carrier: { enabled: true, code: { notIn: [] } },
    }),
  });
});
it("rejects a new selection during another run and resumes the persisted selection", async () => {
  mock.batch.shipmentIds = ["one", "two"];
  await expect(startBulkSync("operator", ["outside"])).rejects.toThrow(
    "Conclua o lote atual",
  );
  expect(mock.update).not.toHaveBeenCalled();
  expect((await startBulkSync("operator"))?.selectedCount).toBe(2);
  expect((await startBulkSync("operator", ["two", "one"]))?.runId).toBe(
    mock.batch.runId,
  );
});
it("does not turn an explicit empty selection into a global update", async () => {
  await expect(startBulkSync("operator", [])).rejects.toThrow(
    "Selecione entre 1 e 50",
  );
  expect(mock.update).not.toHaveBeenCalled();
});
it("clears the previous selection when starting a new global queue after completion", async () => {
  mock.batch.status = "DONE";
  mock.batch.shipmentIds = ["old-selection"];
  const summary = await startBulkSync("operator");
  expect(mock.batch.shipmentIds).toEqual([]);
  expect(summary?.selectedCount).toBe(0);
  for (const [query] of mock.count.mock.calls)
    expect(query.where).not.toHaveProperty("id");
});

it.each([
  [false, false, false, false, false],
  [false, false, true, false, false, false, true, false, false, false],
])(
  "persists a failure window between rounds %#",
  async (...results: boolean[]) => {
    for (const [i] of results.entries())
      mock.find.mockResolvedValueOnce({
        id: String(i),
        carrier: { code: "ALFA" },
      });
    mock.find.mockResolvedValue(null);
    const run = vi.fn(async (id: string) =>
      results[Number(id)] ? { ok: true } : { ok: false, code: "NOT_FOUND" },
    );
    const round = () =>
      processBulkSync(mock.batch.runId, "operator", run, async () => {});
    const first = await round();
    expect(first?.errors).toEqual({});
    for (let i = 3; i < results.length; i += 3) await round();
    expect(mock.batch.blockedCarriers).toEqual(["ALFA"]);
    const resumed = await retryBlockedCarriers(mock.batch.runId, "operator");
    const failures = results.filter((v) => !v).length;
    expect(resumed?.stats.ALFA.reasons).toEqual({ NOT_FOUND: failures });
    mock.find.mockResolvedValueOnce({ id: "100", carrier: { code: "ALFA" } });
    const probe = await round();
    expect(probe?.errors).toEqual({ ALFA: "NOT_FOUND" });
    expect(probe?.stats.ALFA.failed).toBe(failures + 1);
  },
);
it("ends a paused batch without changing shipments, counters or deadlines", async () => {
  Object.assign(mock.batch, {
    processed: 20,
    failed: 19,
    succeeded: 1,
    errors: { ALFA: "INVALID_ALFA_RESPONSE" },
  });
  const summary = await finishBulkSync(mock.batch.runId, "operator");
  expect(summary).toMatchObject({
    status: "DONE",
    processed: 20,
    failed: 19,
    succeeded: 1,
    errors: { ALFA: "INVALID_ALFA_RESPONSE" },
  });
  expect(mock.shipmentUpdate).not.toHaveBeenCalled();
  expect(mock.audit).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ action: "BULK_SYNC_FINISH" }),
    }),
  );
});
it("refuses to end a leased batch", async () => {
  mock.update.mockResolvedValue({ count: 0 });
  await expect(finishBulkSync(mock.batch.runId, "operator")).rejects.toThrow(
    "andamento",
  );
  expect(mock.audit).not.toHaveBeenCalled();
});
it("requires invoices and excludes missing Olist tracking codes from the queue", async () => {
  mock.batch.status = "DONE";
  await startBulkSync("operator");
  expect(mock.count.mock.calls[0][0].where).toMatchObject({
    status: { notIn: ["DELIVERED", "RETURNED", "CANCELLED"] },
    invoices: { some: {} },
    OR: [
      { carrier: { code: { not: "OLIST" } } },
      {
        carrier: { code: "OLIST" },
        olistTrackingCode: { not: null },
        NOT: { olistTrackingCode: "" },
      },
    ],
  });
});

it("limits a retest to suspended carriers and removes successful probes from the round", async () => {
  mock.batch.blockedCarriers = ["ALFA", "ICARO"];
  await retryBlockedCarriers(mock.batch.runId, "operator");
  mock.find
    .mockResolvedValueOnce({ id: "a", carrier: { code: "ALFA" } })
    .mockResolvedValue(null);
  const summary = await processBulkSync(
    mock.batch.runId,
    "operator",
    async () => ({ ok: true }),
    async () => {},
    true,
  );
  expect(mock.find.mock.calls[0][0].where.AND).toContainEqual({
    carrier: { code: { in: ["ALFA", "ICARO"] } },
  });
  expect(mock.find.mock.calls[1][0].where.AND).toContainEqual({
    carrier: { code: { in: ["ICARO"] } },
  });
  expect(summary?.stats.ALFA.probe).toBe(false);
  expect(summary?.stats.ICARO.probe).toBe(true);
});

it("continues ALFA after one invalid payload and links the failed shipment", async () => {
  mock.find
    .mockResolvedValueOnce({ id: "bad", carrier: { code: "ALFA" } })
    .mockResolvedValueOnce({ id: "good", carrier: { code: "ALFA" } })
    .mockResolvedValue(null);
  const run = vi.fn(async (id: string) =>
    id === "bad" ? { ok: false, code: "INVALID_ALFA_RESPONSE" } : { ok: true },
  );
  const summary = await processBulkSync(
    mock.batch.runId,
    "operator",
    run,
    async () => {},
  );
  expect(summary).toMatchObject({
    processed: 2,
    succeeded: 1,
    failed: 1,
    errors: {},
    stats: {
      ALFA: { lastInvalidAlfaId: "bad", reasons: { INVALID_ALFA_RESPONSE: 1 } },
    },
  });
  expect(mock.batch.blockedCarriers).toEqual([]);
  expect(run).toHaveBeenCalledWith(
    "good",
    undefined,
    undefined,
    mock.batch.cutoff,
    undefined,
    undefined,
    "bulk",
  );
});

it("continues OLIST after an invalid response and identifies the affected shipment", async () => {
  mock.find
    .mockResolvedValueOnce({ id: "bad", carrier: { code: "OLIST" } })
    .mockResolvedValueOnce({ id: "good", carrier: { code: "OLIST" } })
    .mockResolvedValue(null);
  const summary = await processBulkSync(
    mock.batch.runId,
    "operator",
    async (id) =>
      id === "bad"
        ? { ok: false, code: "INVALID_OLIST_ENVIOS_RESPONSE" }
        : { ok: true },
    async () => {},
  );
  expect(summary).toMatchObject({
    processed: 2,
    succeeded: 1,
    failed: 1,
    errors: {},
    stats: {
      OLIST: {
        lastInvalidOlistId: "bad",
        reasons: { INVALID_OLIST_ENVIOS_RESPONSE: 1 },
      },
    },
  });
  expect(mock.batch.blockedCarriers).toEqual([]);
});

it.each([
  ["ALFA", "INVALID_ALFA_RESPONSE"],
  ["OLIST", "INVALID_OLIST_ENVIOS_RESPONSE"],
])(
  "allows one invalid %s response on a legacy probe but stops at five consecutive failures",
  async (carrier, code) => {
    mock.batch.blockedCarriers = [carrier];
    mock.batch.errors = { [carrier]: code };
    await retryBlockedCarriers(mock.batch.runId, "operator");
    const run = vi.fn(async () => ({ ok: false, code }));
    const round = (probe = false) =>
      processBulkSync(mock.batch.runId, "operator", run, async () => {}, probe);
    mock.find
      .mockResolvedValueOnce({ id: "1", carrier: { code: carrier } })
      .mockResolvedValue(null);
    expect((await round(true))?.errors).toEqual({});
    for (let i = 2; i <= 5; i++)
      mock.find.mockResolvedValueOnce({
        id: String(i),
        carrier: { code: carrier },
      });
    expect((await round())?.errors).toEqual({});
    expect((await round())?.errors).toEqual({ [carrier]: code });
    expect(mock.batch.blockedCarriers).toEqual([carrier]);
  },
);

it("mantém o lote de diagnóstico restrito às entregas Olist sem data em todas as páginas", async () => {
  mock.batch.status = "DONE";
  const ids = Array.from({ length: 687 }, (_, i) => "pedido-" + i).sort();
  const result = await startBulkSync("operator", ids, true);
  expect(result?.diagnostic).toBe(true);
  for (const [query] of mock.count.mock.calls) {
    expect(query.where).toMatchObject({
      id: { in: ids },
      carrier: { enabled: true, code: { equals: "OLIST" } },
      status: "DELIVERED",
      deliveredAt: null,
      invoices: { some: {} },
      nextSyncAt: { lte: expect.any(Date) },
    });
  }
  await expect(startBulkSync("operator", [], true)).rejects.toThrow(
    "Selecione",
  );
});
