import { z } from "zod";
import { db } from "./db";
import {
  type getOlistOrder,
  olistShipmentData,
  olistShipmentRegistration,
} from "./olist";
import { documentHash, HttpError } from "./security";
import { createShipment } from "./shipments";

type RegistrationResult =
  | "ok"
  | "cadastrada"
  | "conflito"
  | "sem-chave"
  | "sem-remessa"
  | "dados-incompletos";
type OlistOrder = Awaited<ReturnType<typeof getOlistOrder>>;

export async function importedOlistOrderIds(
  ids: number[],
): Promise<Set<string>> {
  if (!ids.length) return new Set<string>();
  const shipments: { olistOrderId: string | null }[] =
    await db.shipment.findMany({
      where: { olistOrderId: { in: ids.map(String) } },
      select: { olistOrderId: true },
    });
  return new Set(
    shipments.flatMap(({ olistOrderId }) =>
      olistOrderId === null ? [] : [olistOrderId],
    ),
  );
}

export async function registerOrLinkOlistShipment(
  order: OlistOrder,
  actorId: string,
  allowCreation: boolean,
  onlyNew = false,
): Promise<RegistrationResult> {
  const data = olistShipmentData(order);
  if (!data) return "sem-chave";
  const { accessKey, ...fields } = data;

  return db.$transaction(async (tx): Promise<RegistrationResult> => {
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
        ...(onlyNew
          ? { olistOrderId: null }
          : {
              OR: [
                { olistOrderId: null },
                { olistOrderId: fields.olistOrderId },
              ],
            }),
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
    if (z.iso.date().safeParse(order.dataPrevista).success) {
      await tx.shipment.updateMany({
        where: {
          id: shipmentId,
          carrier: { code: "OLIST" },
          estimatedDelivery: null,
        },
        data: {
          estimatedDelivery: new Date(order.dataPrevista + "T15:00:00Z"),
        },
      });
    }
    if (!created && order.situacao === 6) {
      await tx.shipment.updateMany({
        where: {
          id: shipmentId,
          carrier: { code: "OLIST" },
          status: { notIn: ["DELIVERED", "RETURNED", "CANCELLED"] },
        },
        data: { status: "DELIVERED" },
      });
    }
    await tx.auditLog.create({
      data: { actorId, action: "OLIST_SHIPMENT_LINK", entityId: shipmentId },
    });
    return created ? "cadastrada" : "ok";
  });
}
