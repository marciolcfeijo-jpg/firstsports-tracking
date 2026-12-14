import { issueDateSchema, validDocument, digits } from "./validation";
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

const addressSchema = z.object({
  municipio: z.string().nullish(),
  uf: z.string().nullish(),
});

const detailSchema = orderSchema.extend({
  dataEnvio: z.string().nullish(),
  cliente: z
    .object({
      nome: z.string().nullish(),
      cpfCnpj: z.string().nullish(),
      endereco: addressSchema.nullish(),
    })
    .nullish(),
  enderecoEntrega: addressSchema
    .extend({
      nomeDestinatario: z.string().nullish(),
      cpfCnpj: z.string().nullish(),
    })
    .nullish(),
  notaFiscal: z
    .object({
      numero: z.string().nullish(),
      serie: z.string().nullish(),
      chaveAcesso: z.string().nullish(),
      dataEmissao: z.string().nullish(),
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
  filter?: { dataAtualizacao?: string; orderBy: "asc" | "desc" },
) {
  const query = new URLSearchParams({
    offset: String(offset),
    limit: String(olistPageSize),
  });
  if (filter) query.set("orderBy", filter.orderBy);
  if (filter?.dataAtualizacao)
    query.set("dataAtualizacao", filter.dataAtualizacao);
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

function invoiceDate(value?: string | null) {
  const raw = value?.trim() ?? "";
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(raw)?.[1];
  const br = /^(\d{2})\/(\d{2})\/(\d{4})(?: |$)/.exec(raw);
  const parsed = issueDateSchema.safeParse(
    iso ?? (br && `${br[3]}-${br[2]}-${br[1]}`),
  );
  return parsed.success ? parsed.data : undefined;
}

export function olistShipmentRegistration(
  order: z.infer<typeof detailSchema>,
  accessKey: string,
) {
  if (!/^\d{44}$/.test(accessKey) || accessKey.slice(20, 22) !== "55")
    return null;
  const issuer = accessKey.slice(6, 20);
  const series = Number(accessKey.slice(22, 25));
  const number = Number(accessKey.slice(25, 34));
  const fiscalNumber = order.notaFiscal?.numero?.trim();
  const fiscalSeries = order.notaFiscal?.serie?.trim();
  if (
    !validDocument(issuer) ||
    !number ||
    !fiscalNumber ||
    !/^\d{1,9}$/.test(fiscalNumber) ||
    Number(fiscalNumber) !== number ||
    !fiscalSeries ||
    !/^\d{1,3}$/.test(fiscalSeries) ||
    Number(fiscalSeries) !== series
  )
    return null;

  const address = order.enderecoEntrega;
  const customer = order.cliente;
  const document = digits(
    address?.cpfCnpj?.trim() || customer?.cpfCnpj?.trim() || "",
  );
  const name = address?.nomeDestinatario?.trim() || customer?.nome?.trim();
  const issuedAt = invoiceDate(order.notaFiscal?.dataEmissao);
  if (!validDocument(document) || !name || !issuedAt || order.situacao === 2)
    return null;
  return {
    numero_pedido: String(order.numeroPedido),
    numero_nf: String(number),
    serie_nf: String(series),
    cnpj_remetente: issuer,
    cpf_cnpj_destinatario: document,
    nome_cliente: name.slice(0, 120),
    transportadora: "OLIST",
    data_emissao: issuedAt,
    chave_acesso_nf: accessKey,
    cidade_destino: (
      address?.municipio?.trim() ||
      customer?.endereco?.municipio?.trim() ||
      ""
    ).slice(0, 120),
    uf_destino: (
      address?.uf?.trim() ||
      customer?.endereco?.uf?.trim() ||
      ""
    ).toUpperCase(),
  };
}
