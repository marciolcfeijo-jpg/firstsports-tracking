import { olistAccessToken } from "@/lib/olist-connection";
import { apiError, HttpError, noStore, secretMatches } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret || secret.length < 32)
      throw new HttpError(503, "Scheduler não configurado.");
    if (
      !secretMatches(
        request.headers.get("authorization") || "",
        "Bearer " + secret,
      )
    )
      throw new HttpError(401, "Não autorizado.");
    const connected = !!(await olistAccessToken(true));
    return Response.json({ connected }, { headers: noStore });
  } catch (error) {
    return apiError(error);
  }
}
