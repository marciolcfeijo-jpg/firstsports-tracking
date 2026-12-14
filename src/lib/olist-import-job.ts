import { randomUUID } from "node:crypto";
import { CarrierError } from "../../integrations/carriers/types";
import { db } from "./db";
import { getOlistOrder, listOlistOrders } from "./olist";
import { olistAccessToken } from "./olist-connection";
import { registerOrLinkOlistShipment } from "./olist-import";
import { HttpError } from "./security";

const jobId = "olist-shipment-import";
const actorId = "OLIST_SCHEDULER";
const dayMs = 86_400_000;
const saoPauloDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

type Cursor = {
  recentOffset: number;
  historicalOffset: number;
  historicalDone: boolean;
  recentSince: string | null;
  recentStarted: string | null;
  lastRecent: string | null;
};

export async function runOlistImport() {
  const started = Date.now();
  const accessToken = await olistAccessToken();
  if (!accessToken) return { status: "not_connected" } as const;
  const lease = randomUUID();
  const lock = { lease, until: new Date(started + 330_000).toISOString() };
  const [cursor] = await db.$queryRaw<Cursor[]>`
    INSERT INTO "AuditLog" (id, "actorId", "entityId", action, snapshot)
    VALUES (${jobId}, ${actorId}, ${jobId}, 'OLIST_IMPORT_JOB', ${JSON.stringify(lock)}::jsonb)
    ON CONFLICT (id) DO UPDATE
      SET snapshot = "AuditLog".snapshot || ${JSON.stringify(lock)}::jsonb
      WHERE COALESCE(("AuditLog".snapshot->>'until')::timestamptz, '-infinity') <= NOW()
    RETURNING COALESCE((snapshot->>'recentOffset')::int, 0) AS "recentOffset",
      COALESCE((snapshot->>'historicalOffset')::int, 0) AS "historicalOffset",
      COALESCE((snapshot->>'historicalDone')::boolean, false) AS "historicalDone",
      snapshot->>'recentSince' AS "recentSince",
      snapshot->>'recentStarted' AS "recentStarted",
      snapshot->>'lastRecent' AS "lastRecent"
  `;
  if (!cursor) return { status: "waiting" } as const;

  const counts = { created: 0, linked: 0, skipped: 0, conflicts: 0 };
  let pause: "rate_limit" | "time_limit" | "provider_error" | undefined;
  async function save(release = false) {
    const updated = await db.auditLog.updateMany({
      where: { id: jobId, snapshot: { path: ["lease"], equals: lease } },
      data: {
        snapshot: release
          ? { ...cursor, counts, pause: pause ?? null }
          : { ...cursor, ...lock },
      },
    });
    if (!updated.count)
      throw new HttpError(409, "A importação perdeu o bloqueio.");
  }

  async function processPages(history: boolean, limit: number) {
    const field = history ? "historicalOffset" : "recentOffset";
    for (let page = 0; page < limit; page++) {
      if (Date.now() - started > 230_000) {
        pause = "time_limit";
        return;
      }
      const items = await listOlistOrders(cursor[field], fetch, accessToken, {
        orderBy: history ? "asc" : "desc",
        ...(history || !cursor.recentSince
          ? {}
          : { dataAtualizacao: cursor.recentSince }),
      });
      for (const item of items.itens) {
        if (Date.now() - started > 230_000) {
          pause = "time_limit";
          return;
        }
        try {
          if (item.situacao === 2) {
            counts.skipped++;
          } else {
            const order = await getOlistOrder(item.id, fetch, accessToken);
            const result =
              order.situacao === 2
                ? "cancelado"
                : await registerOrLinkOlistShipment(order, actorId, true);
            if (result === "cadastrada") counts.created++;
            else if (result === "ok") counts.linked++;
            else if (result === "conflito") counts.conflicts++;
            else counts.skipped++;
          }
        } catch (error) {
          if (
            (error instanceof CarrierError && error.code === "NOT_FOUND") ||
            (error instanceof HttpError && error.status === 409) ||
            (error instanceof Error &&
              "code" in error &&
              error.code === "P2002")
          ) {
            counts.conflicts++;
          } else {
            throw error;
          }
        }
        cursor[field]++;
      }

      if (!items.itens.length || cursor[field] >= items.paginacao.total) {
        if (history) cursor.historicalDone = true;
        else {
          cursor.lastRecent = cursor.recentStarted;
          cursor.recentStarted = null;
          cursor.recentSince = null;
          cursor.recentOffset = 0;
        }
        return;
      }
      await save();
    }
  }

  try {
    if (!cursor.recentStarted) {
      cursor.recentStarted = new Date(started).toISOString();
      const baseline = cursor.lastRecent
        ? Date.parse(cursor.lastRecent) - dayMs
        : started - 30 * dayMs;
      cursor.recentSince = saoPauloDate.format(baseline);
    }
    await processPages(false, 3);
    if (!pause && !cursor.historicalDone) await processPages(true, 4);
  } catch (error) {
    pause =
      error instanceof CarrierError && error.code === "RATE_LIMITED"
        ? "rate_limit"
        : "provider_error";
  } finally {
    await save(true);
  }
  return {
    status: pause ? "paused" : "processed",
    ...counts,
    historicalDone: cursor.historicalDone,
    pause,
  };
}
