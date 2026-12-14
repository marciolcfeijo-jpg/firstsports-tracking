import { z } from "zod";
import { carrierRequest } from "../../integrations/carriers/http";
import { CarrierError } from "../../integrations/carriers/types";

const base = "https://api.tiny.com.br/public-api/v3";
export const olistPageSize = 20;

const orderSchema = z.object({
  id: z.number().int().positive(),
  numeroPedido: z.number().int(),
  situacao: z.number().int().nullish(),
  dataPrevista: z.string().nullish(),
  ecommerce: z
    .object({
      nome: z.string().nullish(),
      canalVenda: z.string().nullish(),
      numeroPedidoEcommerce: z.string().nullish(),
    })
    .nullish(),
  transportador: z
    .object({
      nome: z.string().nullish(),
      codigoRastreamento: z.string().nullish(),
      urlRastreamento: z.string().nullish(),
    })
    .nullish(),
});

const listSchema = z.object({
  itens: z.array(orderSchema),
  paginacao: z.object({ total: z.number().int().nonnegative() }),
});

const detailSchema = orderSchema.extend({
  dataEnvio: z.string().nullish(),
  notaFiscal: z
    .object({
      numero: z.string().nullish(),
      serie: z.string().nullish(),
      chaveAcesso: z.string().nullish(),
    })
    .nullish(),
});

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  fetcher: typeof fetch,
  token?: string,
) {
  if (!token) throw new CarrierError("OLIST_TOKEN_MISSING", false);

  const body = await carrierRequest(
    base + path,
    {
      method: "GET",
      headers: { Accept: "application/json", Authorization: "Bearer " + token },
    },
    fetcher,
  );
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new CarrierError("INVALID_OLIST_RESPONSE", false);
  return parsed.data;
}

export function listOlistOrders(
  offset: number,
  fetcher = fetch,
  token = process.env.OLIST_API_TOKEN?.trim(),
) {
  const query = new URLSearchParams({
    offset: String(offset),
    limit: String(olistPageSize),
  });
  return request("/pedidos?" + query, listSchema, fetcher, token);
}

export async function getOlistOrder(
  id: number,
  fetcher = fetch,
  token = process.env.OLIST_API_TOKEN?.trim(),
) {
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new CarrierError("INVALID_OLIST_ORDER_ID", false);
  const order = await request("/pedidos/" + id, detailSchema, fetcher, token);
  if (order.id !== id) throw new CarrierError("INVALID_OLIST_RESPONSE", false);
  return order;
}

export async function findOlistOrderByNumber(
  number: number,
  fetcher = fetch,
  token = process.env.OLIST_API_TOKEN?.trim(),
) {
  if (!Number.isSafeInteger(number) || number <= 0)
    throw new CarrierError("INVALID_OLIST_ORDER_NUMBER", false);
  const query = new URLSearchParams({
    numero: String(number),
    offset: "0",
    limit: String(olistPageSize),
  });
  const page = await request("/pedidos?" + query, listSchema, fetcher, token);
  const ids = new Set(
    page.itens
      .filter((item) => item.numeroPedido === number)
      .map((item) => item.id),
  );
  if (ids.size > 1 || page.paginacao.total > page.itens.length)
    throw new CarrierError("AMBIGUOUS_OLIST_ORDER_NUMBER", false);
  const [id] = ids;
  if (id === undefined) throw new CarrierError("NOT_FOUND", false);

  const order = await getOlistOrder(id, fetcher, token);
  if (order.numeroPedido !== number)
    throw new CarrierError("INVALID_OLIST_RESPONSE", false);
  return order;
}

const olistOrderStatuses: Record<number, string> = {
  0: "Aberta",
  1: "Faturada",
  2: "Cancelada",
  3: "Aprovada",
  4: "Preparando envio",
  5: "Enviada",
  6: "Entregue",
  7: "Pronto para envio",
  8: "Dados incompletos",
  9: "Não entregue",
  10: "Em devolução",
};

export function olistOrderStatus(status?: number | null) {
  if (status == null) return "Não informada";
  return olistOrderStatuses[status] ?? `Situação ${status}`;
}

export function olistTrackingUrl(value?: string | null) {
  try {
    const url = new URL(value ?? "");
    if (url.protocol === "https:" && !url.username && !url.password)
      return url.href;
  } catch {
    return undefined;
  }
}

export function olistShipmentData(order: z.infer<typeof detailSchema>) {
  const accessKey = order.notaFiscal?.chaveAcesso?.trim();
  if (!accessKey || !/^\d{44}$/.test(accessKey)) return null;
  return {
    accessKey,
    olistOrderId: String(order.id),
    olistSalesChannel:
      order.ecommerce?.canalVenda?.trim().slice(0, 120) ||
      order.ecommerce?.nome?.trim().slice(0, 120) ||
      undefined,
    olistTrackingCode:
      order.transportador?.codigoRastreamento?.trim().slice(0, 120) ||
      undefined,
    olistTrackingUrl: olistTrackingUrl(order.transportador?.urlRastreamento),
  };
}
