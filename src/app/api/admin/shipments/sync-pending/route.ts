import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { apiError, checkOrigin, noStore, rateLimit } from "@/lib/security";
import {
  bulkSummary,
  finishBulkSync,
  startBulkSync,
  processBulkSync,
  pauseBulkSync,
  retryBlockedCarriers,
} from "@/lib/bulk-sync";
export const runtime = "nodejs";
export const maxDuration = 120;
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start"),
    shipmentIds: z
      .array(z.string().trim().min(1).max(128))
      .min(1)
      .max(50)
      .optional(),
  }),
  z.object({
    action: z.literal("diagnostic"),
    shipmentIds: z.array(z.string().trim().min(1).max(128)).min(1).max(5000),
  }),
  z.object({
    action: z.literal("next"),
    runId: z.uuid(),
    probesOnly: z.boolean().optional(),
  }),
  z.object({ action: z.literal("finish"), runId: z.uuid() }),
  z.object({ action: z.literal("pause"), runId: z.uuid() }),
  z.object({ action: z.literal("retry"), runId: z.uuid() }),
]);
export async function GET() {
  try {
    await requireAdmin();
    return Response.json(await bulkSummary(), { headers: noStore });
  } catch (error) {
    return apiError(error);
  }
}
export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const actor = await requireAdmin(["ADMIN", "OPERATOR"]);
    const body = actionSchema.parse(await request.json());
    if (body.action === "start" || body.action === "diagnostic") {
      await rateLimit("bulk-sync:start:" + actor.id, 3, 60);
      return Response.json(
        body.action === "diagnostic"
          ? await startBulkSync(actor.id, body.shipmentIds, true)
          : await startBulkSync(actor.id, body.shipmentIds),
        {
          headers: noStore,
        },
      );
    }
    if (body.action === "finish")
      return Response.json(await finishBulkSync(body.runId, actor.id), {
        headers: noStore,
      });
    if (body.action === "retry") {
      await rateLimit("bulk-sync:retry:" + actor.id, 3, 60);
      return Response.json(await retryBlockedCarriers(body.runId, actor.id), {
        headers: noStore,
      });
    }
    return Response.json(
      await (body.action === "next"
        ? processBulkSync(
            body.runId,
            actor.id,
            undefined,
            undefined,
            body.probesOnly,
          )
        : pauseBulkSync(body.runId, actor.id)),
      { headers: noStore },
    );
  } catch (error) {
    return apiError(error);
  }
}
