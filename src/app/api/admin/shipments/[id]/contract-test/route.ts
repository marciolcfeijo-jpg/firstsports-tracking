import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { olistPostalCode } from "@/lib/olist-postal";
import { apiError, checkOrigin, HttpError, rateLimit } from "@/lib/security";
import { CorreiosAdapter } from "../../../../../../../integrations/carriers/correios";
import { CarrierError } from "../../../../../../../integrations/carriers/types";

export const maxDuration = 60;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    checkOrigin(request);
    const actor = await requireAdmin(["ADMIN"]);
    const { id } = await context.params;
    await rateLimit("correios-contract:" + actor.id, 3, 60);
    const shipment = await db.shipment.findUnique({
      where: { id },
      select: {
        carrier: { select: { code: true, enabled: true } },
        trackingCode: true,
        olistTrackingCode: true,
        olistEnvios: true,
      },
    });
    if (!shipment) throw new HttpError(404, "Remessa não encontrada.");
    const postal = olistPostalCode(shipment);
    const code =
      shipment.carrier.code === "CORREIOS" ? shipment.trackingCode : postal;
    if (!code)
      throw new HttpError(422, "Objeto dos Correios não identificado.");
    if (
      !shipment.carrier.enabled ||
      (postal &&
        !(
          await db.carrier.findUnique({
            where: { code: "CORREIOS" },
            select: { enabled: true },
          })
        )?.enabled)
    )
      throw new HttpError(422, "Consultas desabilitadas.");
    await db.auditLog.create({
      data: {
        action: "CORREIOS_CONTRACT_TEST",
        entityId: id,
        actorId: actor.id,
      },
    });
    const result = await new CorreiosAdapter().testContract(code);
    return Response.json({ events: result.events.length });
  } catch (error) {
    if (error instanceof CarrierError)
      return Response.json(
        {
          code: error.code,
          responseDiagnostics: error.responseDiagnostics,
          error:
            error.code === "CORREIOS_CONTRACT_METADATA_MISSING"
              ? "Os Correios não informaram contrato e DR válidos para este cartão."
              : undefined,
        },
        { status: 422 },
      );
    return apiError(error);
  }
}
