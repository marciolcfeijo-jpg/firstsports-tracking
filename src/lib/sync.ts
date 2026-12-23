import { TrackenAdapter } from "../../integrations/carriers/tracken";
import { olistPostalCode } from "./olist-postal";
import { OlistEnviosAdapter } from "../../integrations/carriers/olist-envios";
import { olistAccessToken } from "./olist-connection";
import { salesShipmentsWhere } from "./sales-portfolio";
import { recordSyncDiagnostic } from "./sync-diagnostics";
import type { SyncDiagnostic } from "./sync-diagnostic-data";
import { IcaroAdapter } from "../../integrations/carriers/icaro";
import { icaroRequest } from "./icaro-request";
import { CorreiosAdapter } from "../../integrations/carriers/correios";
import { db } from "./db";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { BraspressAdapter } from "../../integrations/carriers/braspress";
import { AlfaAdapter } from "../../integrations/carriers/alfa";
import {
  CarrierError,
  type CarrierTrackingAdapter,
  type CarrierResponseDiagnostics,
  type TrackingResult,
  resultSchema,
} from "../../integrations/carriers/types";
import { HttpError } from "./security";
import {
  automaticShipmentUpdate,
  trackingSchedulerActor,
} from "./automatic-updates";
const olistEnviosAdapter = new OlistEnviosAdapter(() => olistAccessToken(true));
const adapters: Record<string, CarrierTrackingAdapter> = {
  BRASPRESS: new BraspressAdapter(),
  ALFA: new AlfaAdapter(),
  CORREIOS: new CorreiosAdapter(),
  ICARO: new IcaroAdapter(fetch, icaroRequest),
};
export const backoff = (failures: number) =>
  Math.min(24 * 3600000, 5 * 60000 * 2 ** Math.min(failures, 12));
export const fingerprint = (event: {
  externalCode?: string;
  occurredAt: string;
  description: string;
  status: string;
}) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        event.externalCode || "",
        new Date(event.occurredAt).toISOString(),
        event.description,
        event.status,
      ]),
    )
    .digest("hex");
export async function persistTracking(
  tx: Prisma.TransactionClient,
  id: string,
  raw: TrackingResult,
) {
  const r = resultSchema.parse(raw);
  if (r.carrier === "ALFA") {
    const reclassified = r.events
      .filter((event) => event.status !== "UNKNOWN")
      .map((event) => fingerprint({ ...event, status: "UNKNOWN" }));
    if (reclassified.length)
      await tx.trackingEvent.deleteMany({
        where: {
          shipmentId: id,
          status: "UNKNOWN",
          fingerprint: { in: reclassified },
        },
      });
  }
  await tx.trackingEvent.createMany({
    data: r.events.map((e) => ({
      shipmentId: id,
      fingerprint:
        r.carrier === "OLIST" && e.externalCode
          ? e.externalCode
          : fingerprint(e),
      externalCode: e.externalCode,
      occurredAt: new Date(e.occurredAt),
      dateOnly: e.dateOnly ?? false,
      description: e.description,
      location: e.location,
      status: e.status,
    })),
    skipDuplicates: true,
  });
  await tx.shipment.update({
    where: { id },
    data: {
      status: r.currentStatus,
      cte:
        r.carrier === "CORREIOS" || r.carrier === "OLIST"
          ? undefined
          : r.trackingNumber || undefined,
      trackingCode: r.carrier === "CORREIOS" ? r.trackingNumber : undefined,
      proofOfDeliveryUrl: r.proofOfDeliveryUrl || undefined,
      estimatedDelivery: r.estimatedDelivery
        ? new Date(r.estimatedDelivery)
        : undefined,
      deliveredAt: r.deliveredAt ? new Date(r.deliveredAt) : undefined,
      lastSyncedAt: new Date(),
      nextSyncAt: new Date(Date.now() + 2 * 3600000),
      syncFailures: 0,
      lastSyncError: null,
      leaseUntil: null,
      version: { increment: 1 },
    },
  });
}
const dueTrackingFilter: Prisma.ShipmentWhereInput = {
  OR: [
    {
      carrier: { code: { not: "OLIST" } },
      status: { notIn: ["DELIVERED", "RETURNED", "CANCELLED"] },
    },
    {
      carrier: { code: "OLIST" },
      olistTrackingCode: { not: null },
      OR: [
        { status: { notIn: ["DELIVERED", "RETURNED", "CANCELLED"] } },
        { status: "DELIVERED", deliveredAt: null },
      ],
    },
  ],
};

export async function syncShipment(
  id: string,
  adapterOverride?: CarrierTrackingAdapter,
  invoiceNumber?: string,
  dueAt?: Date,
  requestId = randomUUID(),
  sellerId?: string,
  source?: "scheduled" | "bulk",
): Promise<{
  ok: boolean;
  code?: string;
  diagnostics?: TrackingResult["diagnostics"];
  responseDiagnostics?: CarrierResponseDiagnostics;
  skipped?: boolean;
}> {
  const claimed = await db.shipment.updateMany({
    where: {
      id,
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
      AND: [
        ...(sellerId ? [salesShipmentsWhere(sellerId)] : []),
        ...(dueAt ? [dueTrackingFilter] : []),
      ],
      ...(dueAt
        ? {
            nextSyncAt: { lte: dueAt },
            carrier: { enabled: true },
            invoices: { some: {} },
          }
        : {}),
    },
    data: { leaseUntil: new Date(Date.now() + 120000) },
  });
  if (!claimed.count)
    throw new HttpError(
      409,
      "Sincronização em andamento ou remessa inexistente",
    );
  const started = Date.now();
  const carrierLeaseToken = randomUUID();
  let lockedCarrier: string | undefined;
  let phase: SyncDiagnostic["phase"] = "load_shipment";
  try {
    const shipment = await db.shipment.findUniqueOrThrow({
      where: { id },
      include: { carrier: true, invoices: true, order: true },
    });
    const fromOlist = shipment.carrier.code === "OLIST";
    const postalCode = olistPostalCode(shipment);
    if (!shipment.carrier.enabled && !adapterOverride)
      throw new CarrierError("INTEGRATION_DISABLED", false);
    const postalCarrier =
      postalCode && !adapterOverride
        ? await db.carrier.findUnique({
            where: { code: "CORREIOS" },
            select: { id: true, enabled: true },
          })
        : null;
    if (postalCode && !adapterOverride && !postalCarrier?.enabled)
      throw new CarrierError("CORREIOS_DISABLED", false);
    const carrierId = postalCarrier?.id ?? shipment.carrierId;
    phase = "claim_carrier";
    const carrierClaim = await db.carrier.updateMany({
      where: {
        id: carrierId,
        OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: new Date() } }],
      },
      data: {
        syncLeaseUntil: new Date(Date.now() + 120000),
        syncLeaseToken: carrierLeaseToken,
      },
    });
    if (!carrierClaim.count) throw new CarrierError("CARRIER_BUSY", true);
    lockedCarrier = carrierId;
    const adapter: CarrierTrackingAdapter =
      adapterOverride ||
      (postalCode
        ? adapters.CORREIOS
        : fromOlist
          ? olistEnviosAdapter
          : shipment.carrier.code === "TM"
            ? new TrackenAdapter(shipment.carrier.cnpj)
            : adapters[shipment.carrier.code]);
    if (!adapter) throw new CarrierError("UNSUPPORTED_CARRIER", false);
    phase = "configuration";
    const config = adapter.validateConfiguration();
    if (!config.valid)
      throw new CarrierError(config.reason || "CONFIGURATION_ERROR", false);
    const candidates =
      invoiceNumber === undefined
        ? shipment.invoices
        : shipment.invoices.filter((i) => i.number === invoiceNumber);
    if (invoiceNumber !== undefined && candidates.length > 1)
      throw new CarrierError("AMBIGUOUS_INVOICE", false);
    const invoice = candidates[0];
    if (!invoice) throw new CarrierError("INVOICE_MISSING", false);
    phase = "carrier_request";
    const input = {
      trackingCode:
        postalCode ||
        (fromOlist ? shipment.olistTrackingCode : shipment.trackingCode) ||
        undefined,
      invoiceAccessKey: invoice.accessKey || undefined,
      orderNumber: shipment.order.number,
      issuedAt: new Date(
        shipment.issuedAt.toISOString().slice(0, 10) + "T00:00:00-03:00",
      ).toISOString(),
      invoiceNumber: invoice.number,
      invoiceSeries: invoice.series,
      senderDocument: shipment.senderDocument,
      payerDocument: shipment.payerDocument || undefined,
    };
    // Keep both leases and persist only the final outcome of this shipment.
    const result = await adapter
      .trackShipment(input)
      .catch(async (error: unknown) => {
        if (
          source !== "bulk" ||
          shipment.carrier.code !== "ALFA" ||
          !(error instanceof CarrierError) ||
          error.code !== "INVALID_ALFA_RESPONSE"
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return adapter.trackShipment(input);
      });
    phase = "save_tracking";
    await db.$transaction(async (tx) => {
      if (
        fromOlist &&
        shipment.status === "DELIVERED" &&
        result.currentStatus !== "DELIVERED" &&
        !shipment.deliveredAt
      )
        throw new CarrierError(
          postalCode
            ? "CORREIOS_DELIVERY_DATE_UNAVAILABLE"
            : "OLIST_ENVIOS_DELIVERY_DATE_UNAVAILABLE",
          true,
        );
      await persistTracking(
        tx,
        id,
        postalCode ? { ...result, trackingNumber: undefined } : result,
      );
      await tx.syncLog.create({
        data: {
          shipmentId: id,
          success: true,
          durationMs: Date.now() - started,
        },
      });
      if (source === "scheduled")
        await tx.auditLog.create({
          data: {
            actorId: trackingSchedulerActor,
            action: automaticShipmentUpdate,
            entityId: id,
            snapshot: {
              invoiceNumber: invoice.number,
              invoiceSeries: invoice.series,
            },
          },
        });
    });
    return { ok: true, diagnostics: result.diagnostics };
  } catch (e) {
    const code = e instanceof CarrierError ? e.code : "SYNC_FAILED";
    if (code === "CARRIER_BUSY") {
      await db.shipment.update({ where: { id }, data: { leaseUntil: null } });
      return { ok: false, code, skipped: true };
    }
    await recordSyncDiagnostic(id, requestId, phase, e);
    const shipment = await db.shipment.findUniqueOrThrow({ where: { id } });
    await db.$transaction([
      db.shipment.update({
        where: { id },
        data: {
          leaseUntil: null,
          syncFailures: { increment: 1 },
          lastSyncError: code,
          nextSyncAt: new Date(
            Date.now() +
              (e instanceof CarrierError && !e.retryable
                ? 86400000
                : backoff(shipment.syncFailures)),
          ),
        },
      }),
      db.syncLog.create({
        data: {
          shipmentId: id,
          success: false,
          code,
          durationMs: Date.now() - started,
        },
      }),
    ]);
    return {
      ok: false,
      code,
      ...(e instanceof CarrierError &&
      e.responseDiagnostics &&
      e.responseDiagnostics.carrier !== "ICARO"
        ? { responseDiagnostics: e.responseDiagnostics }
        : {}),
    };
  } finally {
    if (lockedCarrier)
      await db.carrier.updateMany({
        where: { id: lockedCarrier, syncLeaseToken: carrierLeaseToken },
        data: { syncLeaseUntil: null, syncLeaseToken: null },
      });
  }
}
export const scheduledTrackingBatches = 10;

export async function syncDue(
  run: typeof syncShipment = syncShipment,
  { maxBatches = 1, carrier }: { maxBatches?: number; carrier?: string } = {},
) {
  const cutoff = new Date();
  const deadline = Date.now() + 240_000;
  const attempted: string[] = [];
  const results = [];
  const splitPostal = carrier === "CORREIOS" || carrier === "OLIST";
  const codes =
    carrier === "CORREIOS"
      ? ["CORREIOS", "OLIST"]
      : carrier
        ? [carrier]
        : undefined;
  const enabled =
    !carrier ||
    (
      await db.carrier.findUnique({
        where: { code: carrier },
        select: { enabled: true },
      })
    )?.enabled;
  const limit = maxBatches * 10;
  const take = splitPostal ? 200 : 10;
  let after: Prisma.ShipmentWhereInput = {};
  while (enabled && attempted.length < limit && Date.now() < deadline) {
    const due = await db.shipment.findMany({
      where: {
        AND: [dueTrackingFilter, after],
        nextSyncAt: { lte: cutoff },
        carrier: { enabled: true, ...(codes ? { code: { in: codes } } : {}) },
        invoices: { some: {} },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: cutoff } }],
        id: { notIn: attempted },
      },
      select: {
        id: true,
        nextSyncAt: true,
        issuedAt: true,
        carrier: { select: { code: true } },
        olistTrackingCode: true,
        olistEnvios: true,
      },
      take,
      orderBy: [{ nextSyncAt: "asc" }, { issuedAt: "asc" }, { id: "asc" }],
    });
    for (const shipment of due) {
      if (attempted.length >= limit) break;

      if (
        splitPostal &&
        (olistPostalCode(shipment) ? "CORREIOS" : shipment.carrier.code) !==
          carrier
      )
        continue;
      if (Date.now() >= deadline) break;
      attempted.push(shipment.id);
      try {
        results.push(
          await run(
            shipment.id,
            undefined,
            undefined,
            cutoff,
            undefined,
            undefined,
            "scheduled",
          ),
        );
      } catch {
        results.push({ ok: false, code: "BUSY" });
      }
    }
    if (due.length < take) break;
    // The last shipment can be rescheduled during processing. Keep its original sort keys.
    const { nextSyncAt, issuedAt, id } = due[due.length - 1];
    after = {
      OR: [
        { nextSyncAt: { gt: nextSyncAt } },
        { nextSyncAt, issuedAt: { gt: issuedAt } },
        { nextSyncAt, issuedAt, id: { gt: id } },
      ],
    };
  }
  // Expired pre-validation data contains PII; purge on the scheduled worker.
  await db.importRow.updateMany({
    where: {
      batch: { createdAt: { lt: new Date(Date.now() - 7 * 86400000) } },
    },
    data: { data: { redacted: true } },
  });
  await db.rateLimit.deleteMany({
    where: { resetAt: { lt: new Date(Date.now() - 86400000) } },
  });
  return { processed: results.length, results };
}
