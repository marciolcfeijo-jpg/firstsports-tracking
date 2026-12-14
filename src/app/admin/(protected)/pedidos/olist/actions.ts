"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  getOlistOrder,
  olistShipmentData,
  olistShipmentRegistration,
} from "@/lib/olist";
import { olistAccessToken } from "@/lib/olist-connection";
import { documentHash, HttpError, rateLimit } from "@/lib/security";
import { createShipment } from "@/lib/shipments";

type OlistOrder = Awaited<ReturnType<typeof getOlistOrder>>;

async function registerOrLink(
  order: OlistOrder,
  actorId: string,
  allowCreation: boolean,
) {
  const data = olistShipmentData(order);
  if (!data) return "sem-chave";
  const { accessKey, ...fields } = data;

  return db.$transaction(async (tx) => {
    const invoice = await tx.shipmentInvoice.findUnique({
      where: { accessKey },
      select: { shipmentId: true },
    });
    let shipmentId = invoice?.shipmentId;
    let created = false;
    if (!shipmentId) {
      if (!allowCreation) return "sem-remessa";
      const registration = olistShipmentRegistration(order, accessKey);
      if (!registration) return "dados-incompletos";

      const fiscalInvoice = await tx.shipmentInvoice.findUnique({
        where: {
          issuerDocument_series_number: {
            issuerDocument: registration.cnpj_remetente,
            series: registration.serie_nf,
            number: registration.numero_nf,
          },
        },
        select: {
          id: true,
          accessKey: true,
          shipmentId: true,
          shipment: {
            select: {
              order: {
                select: { customer: { select: { documentHash: true } } },
              },
            },
          },
        },
      });
      if (fiscalInvoice) {
        if (
          fiscalInvoice.accessKey ||
          fiscalInvoice.shipment.order.customer.documentHash !==
            documentHash(registration.cpf_cnpj_destinatario)
        )
          return "conflito";
        const claimed = await tx.shipmentInvoice.updateMany({
          where: {
            id: fiscalInvoice.id,
            shipmentId: fiscalInvoice.shipmentId,
            accessKey: null,
          },
          data: { accessKey },
        });
        if (!claimed.count)
          throw new HttpError(409, "Nota alterada durante a importação.");
        shipmentId = fiscalInvoice.shipmentId;
      } else {
        await tx.carrier.upsert({
          where: { code: "OLIST" },
          create: { code: "OLIST", name: "Olist", enabled: false },
          update: {},
        });
        const shipment = await createShipment(
          registration,
          actorId,
          tx,
          undefined,
          "olist",
        );
        if (shipment.duplicate)
          throw new HttpError(409, "Remessa cadastrada durante a importação.");
        shipmentId = shipment.id;
        created = true;
      }
    }

    const update = await tx.shipment.updateMany({
      where: {
        id: shipmentId,
        invoices: { some: { accessKey } },
        OR: [{ olistOrderId: null }, { olistOrderId: fields.olistOrderId }],
      },
      data: {
        ...fields,
        ...(created && order.situacao === 6
          ? { status: "DELIVERED" as const }
          : {}),
      },
    });
    if (!update.count)
      throw new HttpError(409, "Vínculo de rastreio incompatível.");
    await tx.auditLog.create({
      data: { actorId, action: "OLIST_SHIPMENT_LINK", entityId: shipmentId },
    });
    return created ? "cadastrada" : "ok";
  });
}

export async function linkOlistShipment(form: FormData) {
  const actor = await requireAdmin(["ADMIN"]);
  const id = Number(form.get("pedido"));
  if (!Number.isSafeInteger(id) || id <= 0) redirect("/admin/pedidos/olist");

  let result: string;
  try {
    await rateLimit("olist:vinculo:" + actor.id, 20, 60);
    const order = await getOlistOrder(id, fetch, await olistAccessToken());
    result = await registerOrLink(
      order,
      actor.id,
      form.get("cadastrar") === "sim",
    );
  } catch (error) {
    result =
      (error instanceof HttpError && error.status === 409) ||
      (error instanceof Error && "code" in error && error.code === "P2002")
        ? "conflito"
        : "erro";
  }
  if (result === "ok" || result === "cadastrada")
    revalidatePath("/admin/pedidos");
  redirect(
    "/admin/pedidos/olist?" +
      new URLSearchParams({ pedido: String(id), vinculo: result }),
  );
}
