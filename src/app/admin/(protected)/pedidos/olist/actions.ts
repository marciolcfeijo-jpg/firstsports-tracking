"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { getOlistOrder, olistShipmentData } from "@/lib/olist";
import { olistAccessToken } from "@/lib/olist-connection";
import { rateLimit } from "@/lib/security";

export async function linkOlistShipment(form: FormData) {
  const actor = await requireAdmin(["ADMIN"]);
  const id = Number(form.get("pedido"));
  if (!Number.isSafeInteger(id) || id <= 0) redirect("/admin/pedidos/olist");

  let result = "erro";
  try {
    await rateLimit("olist:vinculo:" + actor.id, 20, 60);
    const order = await getOlistOrder(id, fetch, await olistAccessToken());
    const data = olistShipmentData(order);
    if (data) {
      const { accessKey, ...fields } = data;
      result = await db.$transaction(async (tx) => {
        const invoice = await tx.shipmentInvoice.findUnique({
          where: { accessKey },
          select: { shipmentId: true },
        });
        if (!invoice) return "sem-remessa";
        const update = await tx.shipment.updateMany({
          where: {
            id: invoice.shipmentId,
            invoices: { some: { accessKey } },
            OR: [{ olistOrderId: null }, { olistOrderId: fields.olistOrderId }],
          },
          data: fields,
        });
        if (!update.count) return "conflito";
        await tx.auditLog.create({
          data: {
            actorId: actor.id,
            action: "OLIST_SHIPMENT_LINK",
            entityId: invoice.shipmentId,
          },
        });
        return "ok";
      });
    } else {
      result = "sem-chave";
    }
  } catch {
    result = "erro";
  }
  if (result === "ok") revalidatePath("/admin/pedidos");
  redirect(
    "/admin/pedidos/olist?" +
      new URLSearchParams({
        pedido: String(id),
        vinculo: result,
      }),
  );
}
