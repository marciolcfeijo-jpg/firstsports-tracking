import { olistAccessToken } from "@/lib/olist-connection";
import { apiError, HttpError, secretMatches } from "@/lib/security";
import { scheduledTrackingBatches, syncDue } from "@/lib/sync";
import { db } from "@/lib/db";
export async function runSync(r: Request, carrier?: string) {
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret || secret.length < 32)
      throw new HttpError(503, "Scheduler não configurado");
    if (
      !secretMatches(r.headers.get("authorization") || "", "Bearer " + secret)
    )
      throw new HttpError(401, "Não autorizado");
    if (carrier !== undefined) {
      if (
        !["ALFA", "BRASPRESS", "ICARO", "TM", "CORREIOS", "OLIST"].includes(
          carrier,
        )
      )
        throw new HttpError(400, "Transportadora inválida");
      const now = new Date();
      const day = now.toLocaleDateString("sv-SE", {
        timeZone: "America/Sao_Paulo",
      });
      const claim = await db.rateLimit.createMany({
        data: [
          {
            key: "cron:tracking:" + carrier + ":" + day,
            count: 1,
            resetAt: new Date(now.getTime() + 86400000),
          },
        ],
        skipDuplicates: true,
      });
      if (!claim.count) return Response.json({ processed: 0, duplicate: true });
    }
    if (carrier === "OLIST") {
      try {
        await olistAccessToken(true);
      } catch {
        console.warn("Olist Envios: não foi possível renovar a autorização.");
      }
    }
    const result = await syncDue(undefined, {
      carrier,
      maxBatches: carrier ? scheduledTrackingBatches : 1,
    });
    if (carrier)
      console.info("Scheduled tracking sync", {
        carrier,
        processed: result.processed,
        succeeded: result.results.filter(({ ok }) => ok).length,
      });
    return Response.json(result);
  } catch (e) {
    return apiError(e);
  }
}
