import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { syncShipment } from "./sync";
import { HttpError } from "./security";
const ID = "pending";
const STOP_CARRIER = new Set([
  "AUTH_FAILED",
  "CORREIOS_DISABLED",
  "OLIST_ENVIOS_NOT_CONNECTED",
  "OLIST_ENVIOS_CONFIG_MISSING",
  "RATE_LIMITED",
  "CREDENTIALS_MISSING",
  "UNSUPPORTED_CARRIER",
  "INTEGRATION_DISABLED",
  "INVALID_CORREIOS_ENVIRONMENT",
  "TIMEOUT",
  "NETWORK_ERROR",
  "UPSTREAM_HTTP_ERROR",
  "INVALID_JSON",
  "INVALID_CARRIER_DATE",
  "EVENT_DATE_MISSING",
  "MISSING_TRACKING_DATA",
  "UPSTREAM_DATABASE_ERROR",
  "INVALID_XML",
  "INVALID_ALFA_XML",
  "RESPONSE_TOO_LARGE",
  "CARRIER_BUSINESS_ERROR",
  "UNKNOWN_CARRIER_ERROR",
  "UNSUPPORTED_RESPONSE_FORMAT",
  "INVALID_BRASPRESS_RESPONSE",
  "INVALID_CORREIOS_RESPONSE",
  "INVALID_CORREIOS_TOKEN",
  "INVALID_ICARO_RESPONSE",
  "ICARO_PAGINATION_LOOP",
  "ICARO_HISTORY_LIMIT",
  "SYNC_FAILED",
]);
type CarrierStats = {
  succeeded: number;
  failed: number;
  recent: boolean[];
  reasons: Record<string, number>;
  probe: boolean;
  lastInvalidAlfaId?: string;
  lastInvalidOlistId?: string;
};
type BatchReport = {
  diagnostic?: boolean;
  errors: Record<string, string>;
  stats: Record<string, CarrierStats>;
};
// Older runs stored just the carrier-to-error map in this JSON column.
function report(value: unknown): BatchReport {
  if (
    value &&
    typeof value === "object" &&
    "stats" in value &&
    "errors" in value
  )
    return value as BatchReport;
  return { errors: { ...(value as Record<string, string>) }, stats: {} };
}
function carrierStats(state: BatchReport, carrier: string): CarrierStats {
  if (!Object.hasOwn(state.stats, carrier))
    state.stats[carrier] = {
      succeeded: 0,
      failed: 0,
      recent: [],
      reasons: {},
      probe: false,
    };
  return state.stats[carrier];
}
function recordAttempt(
  state: BatchReport,
  carrier: string,
  shipmentId: string,
  result: { ok: boolean; code?: string },
) {
  const stats = carrierStats(state, carrier);
  stats.recent = [...stats.recent, result.ok].slice(-10);
  const probe = stats.probe;
  stats.probe = false;
  if (result.ok) {
    stats.succeeded++;
    return false;
  }
  stats.failed++;
  const code =
    result.code && /^[A-Z][A-Z0-9_]{0,79}$/.test(result.code)
      ? result.code
      : "UNKNOWN_ERROR";
  stats.reasons[code] = (stats.reasons[code] ?? 0) + 1;
  const consecutive =
    stats.recent.length >= 5 && !stats.recent.slice(-5).some(Boolean);
  const frequent =
    stats.recent.length === 10 && stats.recent.filter(Boolean).length <= 2;
  const invalidAlfa = carrier === "ALFA" && code === "INVALID_ALFA_RESPONSE";
  const invalidOlist =
    carrier === "OLIST" && code === "INVALID_OLIST_ENVIOS_RESPONSE";
  if (invalidOlist) stats.lastInvalidOlistId = shipmentId;
  if (invalidAlfa) stats.lastInvalidAlfaId = shipmentId;
  if (
    (probe && !invalidAlfa && !invalidOlist) ||
    STOP_CARRIER.has(code) ||
    consecutive ||
    frequent
  ) {
    state.errors[carrier] = code;
    return true;
  }
  return false;
}
export type BulkSummary = {
  diagnostic?: boolean;
  stats: BatchReport["stats"];
  selectedCount: number;
  runId: string;
  status: string;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  remaining: number;
  eligible: number;
  busy: boolean;
  errors: Record<string, string>;
};
function pendingWhere(
  cutoff: Date,
  blocked: string[] = [],
  shipmentIds: string[] = [],
  diagnostic = false,
): Prisma.ShipmentWhereInput {
  return {
    ...(shipmentIds.length ? { id: { in: shipmentIds } } : {}),
    ...(diagnostic
      ? {
          status: "DELIVERED",
          deliveredAt: null,
          olistTrackingCode: { not: null },
          NOT: { olistTrackingCode: "" },
        }
      : shipmentIds.length
        ? {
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
          }
        : { status: { notIn: ["DELIVERED", "RETURNED", "CANCELLED"] } }),
    invoices: { some: {} },
    OR: [
      { carrier: { code: { not: "OLIST" } } },
      {
        carrier: { code: "OLIST" },
        olistTrackingCode: { not: null },
        NOT: { olistTrackingCode: "" },
      },
    ],
    nextSyncAt: { lte: cutoff },
    carrier: {
      enabled: true,
      code: { notIn: blocked, ...(diagnostic ? { equals: "OLIST" } : {}) },
    },
  };
}
export async function bulkSummary(
  expectedRunId?: string,
): Promise<BulkSummary | null> {
  const batch = await db.bulkSync.findUnique({ where: { id: ID } });
  if (!batch) return null;
  if (expectedRunId && batch.runId !== expectedRunId)
    throw new HttpError(
      409,
      "O lote anterior foi encerrado e uma nova atualização já começou. Confira o progresso atual.",
    );
  const [remaining, eligible] = await Promise.all([
    db.shipment.count({
      where: pendingWhere(
        batch.cutoff,
        [],
        batch.shipmentIds,
        report(batch.errors).diagnostic,
      ),
    }),
    db.shipment.count({
      where: pendingWhere(
        batch.cutoff,
        batch.blockedCarriers,
        batch.shipmentIds,
        report(batch.errors).diagnostic,
      ),
    }),
  ]);
  return {
    selectedCount: batch.shipmentIds?.length ?? 0,
    runId: batch.runId,
    status: batch.status,
    total: batch.total,
    processed: batch.processed,
    succeeded: batch.succeeded,
    failed: batch.failed,
    remaining,
    eligible,
    busy: !!batch.leaseUntil && batch.leaseUntil > new Date(),
    ...report(batch.errors),
  };
}
export async function startBulkSync(
  actorId: string,
  selection?: string[],
  diagnostic = false,
) {
  const shipmentIds = selection ? [...new Set(selection)].sort() : [];
  if (diagnostic && (!shipmentIds.length || shipmentIds.length > 5000))
    throw new HttpError(400, "Selecione de 1 a 5.000 entregas para atualizar.");
  if (
    !diagnostic &&
    selection &&
    (!shipmentIds.length || selection.length > 50)
  )
    throw new HttpError(400, "Selecione entre 1 e 50 remessas da página.");
  const expectedRunId = await db.$transaction(async (tx) => {
    const now = new Date();
    const current = await tx.bulkSync.upsert({
      where: { id: ID },
      create: { id: ID, runId: randomUUID(), cutoff: now },
      update: {},
    });
    if (["ACTIVE", "PAUSED"].includes(current.status)) {
      if (
        selection &&
        (diagnostic !== !!report(current.errors).diagnostic ||
          JSON.stringify([...(current.shipmentIds ?? [])].sort()) !==
            JSON.stringify(shipmentIds))
      )
        throw new HttpError(
          409,
          "Conclua o lote atual antes de atualizar outra seleção.",
        );
      return current.runId;
    }
    const total = await tx.shipment.count({
      where: pendingWhere(now, [], shipmentIds, diagnostic),
    });
    const runId = randomUUID();
    const claim = await tx.bulkSync.updateMany({
      where: { id: ID, runId: current.runId, status: "DONE" },
      data: {
        runId,
        shipmentIds,
        cutoff: now,
        total,
        status: total ? "ACTIVE" : "DONE",
        processed: 0,
        succeeded: 0,
        failed: 0,
        blockedCarriers: [],
        errors: diagnostic ? { diagnostic: true, errors: {}, stats: {} } : {},
        leaseUntil: null,
        leaseToken: null,
      },
    });
    if (!claim.count)
      throw new HttpError(
        409,
        "Uma atualização em massa já foi iniciada. Aguarde e retome o lote existente.",
      );
    await tx.auditLog.create({
      data: { actorId, action: "BULK_SYNC_START", entityId: runId },
    });
    return runId;
  });
  return bulkSummary(expectedRunId);
}
export async function pauseBulkSync(runId: string, actorId: string) {
  const paused = await db.bulkSync.updateMany({
    where: {
      id: ID,
      runId,
      status: { in: ["ACTIVE", "PAUSED"] },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: { status: "PAUSED", leaseToken: null, leaseUntil: null },
  });
  if (paused.count)
    await db.auditLog.create({
      data: { actorId, action: "BULK_SYNC_PAUSE", entityId: runId },
    });
  return bulkSummary();
}
export async function processBulkSync(
  runId: string,
  actorId: string,
  run: typeof syncShipment = syncShipment,
  pace: () => Promise<void> = () =>
    new Promise((resolve) => setTimeout(resolve, 1000)),
  probesOnly = false,
) {
  const token = randomUUID();
  const claim = await db.bulkSync.updateMany({
    where: {
      id: ID,
      runId,
      status: { in: ["ACTIVE", "PAUSED"] },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: {
      status: "ACTIVE",
      leaseToken: token,
      leaseUntil: new Date(Date.now() + 180000),
    },
  });
  if (!claim.count)
    throw new HttpError(
      409,
      "Outro lote está em andamento ou já foi concluído. Aguarde a atualização do progresso.",
    );
  try {
    const batch = await db.bulkSync.findUniqueOrThrow({ where: { id: ID } });
    const blocked = new Set<string>(batch.blockedCarriers);
    const state = report(batch.errors);
    const seen: string[] = [];
    let processed = 0;
    // Leave time for the final carrier call and persistence before Vercel's 120s limit.
    const deadline = Date.now() + 60000;
    for (let index = 0; index < 3; index++) {
      if (Date.now() >= deadline) break;
      const now = new Date();
      const shipment = await db.shipment.findFirst({
        where: {
          AND: [
            pendingWhere(
              batch.cutoff,
              [...blocked],
              batch.shipmentIds,
              report(batch.errors).diagnostic,
            ),
            ...(probesOnly
              ? [
                  {
                    carrier: {
                      code: {
                        in: Object.keys(state.stats).filter(
                          (key) => state.stats[key].probe,
                        ),
                      },
                    },
                  },
                ]
              : []),
            { id: { notIn: seen } },
            { OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
            {
              carrier: {
                OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: now } }],
              },
            },
          ],
        },
        select: { id: true, carrier: { select: { code: true } } },
        orderBy: [{ issuedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      });
      if (!shipment) break;
      if (index) await pace();
      if (Date.now() >= deadline) break;
      seen.push(shipment.id);
      let result;
      try {
        result = await run(
          shipment.id,
          undefined,
          undefined,
          batch.cutoff,
          undefined,
          undefined,
          "bulk",
        );
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) continue;
        throw error;
      }
      if (result.skipped) continue;
      processed++;
      if (recordAttempt(state, shipment.carrier.code, shipment.id, result))
        blocked.add(shipment.carrier.code);
      await db.bulkSync.updateMany({
        where: { id: ID, runId, leaseToken: token },
        data: {
          processed: { increment: 1 },
          succeeded: { increment: result.ok ? 1 : 0 },
          failed: { increment: result.ok ? 0 : 1 },
          blockedCarriers: [...blocked],
          errors: state,
        },
      });
    }
    const [remaining, eligible] = await Promise.all([
      db.shipment.count({
        where: pendingWhere(
          batch.cutoff,
          [],
          batch.shipmentIds,
          report(batch.errors).diagnostic,
        ),
      }),
      db.shipment.count({
        where: pendingWhere(
          batch.cutoff,
          [...blocked],
          batch.shipmentIds,
          report(batch.errors).diagnostic,
        ),
      }),
    ]);
    await db.bulkSync.updateMany({
      where: { id: ID, runId, leaseToken: token },
      data: {
        status:
          remaining === 0
            ? "DONE"
            : eligible && processed
              ? "ACTIVE"
              : "PAUSED",
      },
    });
    await db.auditLog.create({
      data: { actorId, action: "BULK_SYNC_CHUNK", entityId: runId },
    });
  } finally {
    await db.bulkSync.updateMany({
      where: { id: ID, runId, leaseToken: token },
      data: { leaseToken: null, leaseUntil: null },
    });
  }
  return bulkSummary(runId);
}

/** An explicit operator retry removes this run's circuit breakers, never shipment backoff. */
export async function retryBlockedCarriers(runId: string, actorId: string) {
  const batch = await db.bulkSync.findUnique({ where: { id: ID } });
  if (!batch || batch.runId !== runId)
    throw new HttpError(409, "Não foi possível retestar. O lote mudou.");
  const state = report(batch.errors);
  for (const carrier of batch.blockedCarriers) {
    const stats = carrierStats(state, carrier);
    stats.probe = true;
    stats.recent = [];
  }
  state.errors = {};
  const changed = await db.bulkSync.updateMany({
    where: {
      id: ID,
      runId,
      status: { in: ["ACTIVE", "PAUSED"] },
      updatedAt: batch.updatedAt,
      blockedCarriers: { isEmpty: false },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: {
      blockedCarriers: [],
      errors: state,
      status: "PAUSED",
      leaseToken: null,
      leaseUntil: null,
    },
  });
  if (!changed.count)
    throw new HttpError(
      409,
      "Não foi possível retestar agora. Atualize o painel; outro processo pode estar em andamento ou o lote pode ter mudado.",
    );
  await db.auditLog.create({
    data: { actorId, action: "BULK_SYNC_RETRY_CARRIERS", entityId: runId },
  });
  return bulkSummary(runId);
}

export async function finishBulkSync(runId: string, actorId: string) {
  const changed = await db.bulkSync.updateMany({
    where: {
      id: ID,
      runId,
      status: { in: ["ACTIVE", "PAUSED"] },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: { status: "DONE", leaseToken: null, leaseUntil: null },
  });
  if (!changed.count)
    throw new HttpError(
      409,
      "O lote mudou ou ainda há consultas em andamento.",
    );
  await db.auditLog.create({
    data: { actorId, action: "BULK_SYNC_FINISH", entityId: runId },
  });
  return bulkSummary(runId);
}
