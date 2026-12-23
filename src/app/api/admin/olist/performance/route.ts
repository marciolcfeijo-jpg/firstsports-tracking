import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { listOlistOrders, olistPerformanceData } from "@/lib/olist";
import { olistAccessToken } from "@/lib/olist-connection";
import {
  apiError,
  checkOrigin,
  HttpError,
  noStore,
  rateLimit,
} from "@/lib/security";

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    await requireAdmin(["ADMIN", "OPERATOR"]);
    const { offset } = z
      .object({ offset: z.number().int().min(0).max(2147483647) })
      .parse(await request.json());
    await rateLimit("olist:performance", 60, 60);
    const token = await olistAccessToken();
    if (!token)
      throw new HttpError(409, "Conecte a Olist para buscar os pedidos.");
    const page = await listOlistOrders(offset, fetch, token, {
      limit: 100,
      orderBy: "desc",
    });
    const data = page.itens.map((order) => {
      const fields = olistPerformanceData(order);
      return {
        id: String(order.id),
        name: fields.olistCarrierName,
        day: fields.olistOrderDate?.toISOString().slice(0, 10),
      };
    });
    // Only fill missing reporting fields on shipments already linked by Olist ID.
    const updated = data.length
      ? await db.$executeRaw`
 UPDATE "Shipment" AS s
 SET "olistCarrierName"=CASE WHEN s."olistCarrierName" IS NULL OR lower(trim(s."olistCarrierName")) IN ('','olist','olist envios') THEN COALESCE(o.name,s."olistCarrierName") ELSE s."olistCarrierName" END,
 "olistOrderDate"=COALESCE(s."olistOrderDate",o.day)
 FROM jsonb_to_recordset(${JSON.stringify(data)}::jsonb) AS o(id text,name text,day date)
 WHERE s."olistOrderId"=o.id AND (
 (s."olistOrderDate" IS NULL AND o.day IS NOT NULL)
 OR (o.name IS NOT NULL AND (s."olistCarrierName" IS NULL OR lower(trim(s."olistCarrierName")) IN ('','olist','olist envios'))))
`
      : 0;
    return Response.json(
      {
        updated,
        next: offset + data.length,
        total: page.paginacao.total,
        done: !data.length || offset + data.length >= page.paginacao.total,
      },
      { headers: noStore },
    );
  } catch (error) {
    return apiError(error);
  }
}
