import { importedOlistOrderIds } from "@/lib/olist-import";
import { OlistOrderResults } from "./order-results";
import { LinkOlistShipmentForm } from "./link-shipment-form";
import { OlistConnectButton } from "./connect-button";
import Link from "next/link";
import { CarrierError } from "../../../../../../integrations/carriers/types";
import { db } from "@/lib/db";
import {
  findOlistOrderByNumber,
  formatOlistOrderDate,
  getOlistOrder,
  listFilteredOlistOrders,
  type OlistListFilters,
  olistOrderStatus,
  olistOrderStatuses,
  olistShipmentRegistration,
  olistTrackingUrl,
} from "@/lib/olist";
import { olistAccessToken } from "@/lib/olist-connection";
import { requirePageAdmin } from "@/lib/page-auth";
import { HttpError, rateLimit } from "@/lib/security";

export const maxDuration = 120;

const route = "/admin/pedidos/olist";
const linkMessages = new Map([
  [
    "ok",
    "Remessa vinculada. Os dados de rastreio disponíveis já podem aparecer no portal do cliente.",
  ],
  [
    "cadastrada",
    "Remessa cadastrada. O cliente já pode pesquisar pela NF e pelo CPF/CNPJ do destinatário.",
  ],
  [
    "dados-incompletos",
    "Confira a chave, o número, a série e a data de emissão da NF-e, além do nome e do CPF/CNPJ do destinatário no pedido da Olist.",
  ],
  ["erro", "Não foi possível atualizar a remessa pela Olist. Tente novamente."],
  ["sem-remessa", "Não há remessa cadastrada com a chave desta NF-e."],
  ["sem-chave", "Este pedido da Olist ainda não tem uma chave de NF-e válida."],
  [
    "conflito",
    "A remessa mudou ou já está vinculada a outro pedido da Olist. Revise o vínculo antes de tentar novamente.",
  ],
]);
const errors: Record<string, string> = {
  OLIST_TOKEN_MISSING:
    "Clique em Conectar com a Olist para autorizar o aplicativo.",
  OLIST_RECONNECT:
    "A autorização expirou. Clique em Conectar com a Olist novamente.",
  AUTH_FAILED: "A Olist recusou o token ou a permissão de leitura de Pedidos.",
  NOT_FOUND: "Pedido não encontrado na Olist.",
  RATE_LIMITED: "A Olist limitou as consultas. Tente novamente em instantes.",
  INVALID_OLIST_RESPONSE:
    "A resposta da Olist não corresponde ao formato esperado.",
  INVALID_OLIST_ORDER_NUMBER:
    "Informe o número do pedido como aparece na Olist.",
  AMBIGUOUS_OLIST_ORDER_NUMBER:
    "A busca retornou mais de um resultado para esse número. Abra o pedido correspondente na lista.",
  INVALID_OLIST_DATE_RANGE:
    "Confira as datas. A data final deve ser igual ou posterior à inicial.",
  INVALID_OLIST_ORDER_STATUS: "Selecione uma situação válida na Olist.",
  INVALID_OLIST_ORDER_ID: "Informe o ID numérico do pedido na Olist.",
};

export default async function OlistOrders({
  searchParams,
}: {
  searchParams: Promise<{
    offset?: string | string[];
    conexao?: string;
    envios?: string;
    vinculo?: string;
    pedido?: string | string[];
    numero?: string | string[];
    transportadora?: string | string[];
    canal?: string | string[];
    importacao?: string | string[];
    situacao?: string | string[];
    dataInicial?: string | string[];
    dataFinal?: string | string[];
  }>;
}) {
  const admin = await requirePageAdmin(["ADMIN"]);
  const params = await searchParams;
  const offset =
    typeof params.offset === "string" ? Number(params.offset) : NaN;
  const readFilter = (value: string | string[] | undefined, max = 120) =>
    typeof value === "string" ? value.trim().slice(0, max) : "";
  const importacao =
    params.importacao === "todos" || params.importacao === "importados"
      ? params.importacao
      : "pendentes";
  const filters: OlistListFilters = {
    importacao,
    transportadora: readFilter(params.transportadora),
    canal: readFilter(params.canal),
    situacao: readFilter(params.situacao),
    dataInicial: readFilter(params.dataInicial),
    dataFinal: readFilter(params.dataFinal),
  };
  const activeFilters = Object.entries(filters).filter(
    ([key, value]) => value && (key !== "importacao" || value !== "pendentes"),
  );
  function listHref(nextOffset: number, pedido?: number) {
    const query = new URLSearchParams(activeFilters);
    query.set("offset", String(nextOffset));
    if (pedido !== undefined) query.set("pedido", String(pedido));
    return route + "?" + query;
  }
  let list: Awaited<ReturnType<typeof listFilteredOlistOrders>> | undefined;
  let importedIds = new Set<string>();
  let order: Awaited<ReturnType<typeof getOlistOrder>> | undefined;
  let failure: string | undefined;
  if (
    params.offset !== undefined ||
    params.pedido !== undefined ||
    params.numero !== undefined
  ) {
    try {
      await rateLimit("olist:pedidos:" + admin.id, 20, 60);
      if (params.numero !== undefined) {
        if (
          typeof params.numero !== "string" ||
          !/^\d+$/.test(params.numero.trim())
        )
          throw new CarrierError("INVALID_OLIST_ORDER_NUMBER", false);
        order = await findOlistOrderByNumber(
          Number(params.numero),
          fetch,
          await olistAccessToken(),
        );
      } else if (params.pedido !== undefined) {
        if (typeof params.pedido !== "string" || !/^\d+$/.test(params.pedido))
          throw new CarrierError("INVALID_OLIST_ORDER_ID", false);
        order = await getOlistOrder(
          Number(params.pedido),
          fetch,
          await olistAccessToken(),
        );
      } else if (Number.isSafeInteger(offset) && offset >= 0) {
        const result = await listFilteredOlistOrders(
          offset,
          filters,
          fetch,
          await olistAccessToken(),
        );
        importedIds = await importedOlistOrderIds(
          result.items.map(({ id }) => id),
        );
        list = {
          ...result,
          items: result.items.filter(
            ({ id }) =>
              importacao === "todos" ||
              importedIds.has(String(id)) === (importacao === "importados"),
          ),
        };
      } else {
        failure = "Página de pedidos inválida.";
      }
    } catch (error) {
      failure =
        error instanceof HttpError && error.status === 429
          ? error.message
          : (error instanceof CarrierError && errors[error.code]) ||
            "Não foi possível consultar a Olist agora.";
    }
  }

  const key = order?.notaFiscal?.chaveAcesso?.trim();
  const existingInvoice =
    key && /^\d{44}$/.test(key)
      ? await db.shipmentInvoice.findUnique({
          where: { accessKey: key },
          select: {
            shipmentId: true,
            shipment: { select: { olistOrderId: true } },
          },
        })
      : null;
  const registration =
    order && key ? olistShipmentRegistration(order, key) : null;
  const trackingUrl = olistTrackingUrl(order?.transportador?.urlRastreamento);

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Pedidos da Olist</h1>
          <p>
            Consulte os pedidos e vincule o rastreio a uma remessa do portal
            pela chave da NF-e.
          </p>
        </div>
        <Link className="button secondary" prefetch={false} href={listHref(0)}>
          Listar pedidos
        </Link>
      </div>
      <div className="card">
        <div className="actions">
          <OlistConnectButton />
          <OlistConnectButton envios />
        </div>
        {params.envios === "ok" && <p role="status">Olist Envios conectada.</p>}
        {params.envios === "falhou" && (
          <p role="alert" className="notice">
            A autorização da Olist Envios falhou. Confira as credenciais e a URL
            de retorno cadastrada com a Olist.
          </p>
        )}
        {params.conexao === "ok" && (
          <p role="status">
            Olist autorizada. Clique em Listar pedidos para verificar a conexão.
          </p>
        )}
        {params.conexao === "autorizacao-falhou" && (
          <p className="notice" role="alert">
            A autorização não foi concluída. Confira a URL de redirecionamento
            no aplicativo da Olist e tente novamente.
          </p>
        )}
      </div>
      <form className="card" action={route} method="get">
        <label htmlFor="olist-pedido">Número do pedido na Olist</label>
        <input
          id="olist-pedido"
          name="numero"
          defaultValue={typeof params.numero === "string" ? params.numero : ""}
          inputMode="numeric"
          pattern="[0-9]+"
          required
        />
        <button className="button" type="submit">
          Consultar pedido
        </button>
      </form>
      <form className="card orders-filters" action={route} method="get">
        <input type="hidden" name="offset" value="0" />
        <label className="field">
          Transportadora
          <input
            name="transportadora"
            defaultValue={filters.transportadora}
            maxLength={120}
          />
        </label>
        <label className="field">
          Canal de venda
          <input name="canal" defaultValue={filters.canal} maxLength={120} />
        </label>
        <label className="field">
          Situação na Olist
          <select name="situacao" defaultValue={filters.situacao}>
            <option value="">Todas</option>
            {Object.entries(olistOrderStatuses).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Data do pedido de
          <input
            type="date"
            name="dataInicial"
            defaultValue={filters.dataInicial}
          />
        </label>
        <label className="field">
          Data do pedido até
          <input
            type="date"
            name="dataFinal"
            defaultValue={filters.dataFinal}
          />
        </label>
        <label className="field">
          Importação
          <select name="importacao" defaultValue={importacao}>
            <option value="pendentes">Somente não importados</option>
            <option value="importados">Somente importados</option>
            <option value="todos">Todos</option>
          </select>
        </label>
        <button className="button" type="submit">
          Filtrar pedidos
        </button>
        {!!activeFilters.length && (
          <Link prefetch={false} href={route + "?offset=0"}>
            Limpar filtros
          </Link>
        )}
      </form>
      {failure && (
        <p className="notice" role="alert">
          {failure}
        </p>
      )}
      {order && (
        <section className="card">
          <h2>Pedido {order.numeroPedido}</h2>
          <p>
            Data do pedido:{" "}
            {formatOlistOrderDate(order.dataCriacao || order.data)}
          </p>
          <p>
            Situação na Olist:{" "}
            <strong>{olistOrderStatus(order.situacao)}</strong>
          </p>
          {order.dataEnvio && <p>Data de envio na Olist: {order.dataEnvio}</p>}
          {order.dataPrevista && <p>Previsão na Olist: {order.dataPrevista}</p>}
          <p>
            Canal: {order.ecommerce?.canalVenda || order.ecommerce?.nome || "—"}
          </p>
          <p>
            Nota fiscal: {order.notaFiscal?.numero || "—"}
            {order.notaFiscal?.serie
              ? " / série " + order.notaFiscal.serie
              : ""}
          </p>
          <p>Transportadora: {order.transportador?.nome || "—"}</p>
          <p>
            Código de rastreio: {order.transportador?.codigoRastreamento || "—"}
          </p>
          {(existingInvoice || trackingUrl) && (
            <div className="actions my-4">
              {existingInvoice && (
                <Link
                  className="button"
                  href={"/admin/remessas/" + existingInvoice.shipmentId}
                >
                  Abrir remessa da NF-e
                </Link>
              )}
              {trackingUrl && (
                <a
                  className="button secondary"
                  href={trackingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Acompanhar entrega
                </a>
              )}
            </div>
          )}
          {linkMessages.has(params.vinculo ?? "") && (
            <p role="status" className="notice">
              {linkMessages.get(params.vinculo ?? "")}
            </p>
          )}
          {existingInvoice ? (
            <>
              {existingInvoice.shipment.olistOrderId &&
              existingInvoice.shipment.olistOrderId !== String(order.id) ? (
                <p className="notice">
                  A remessa já está vinculada a outro pedido da Olist.
                </p>
              ) : (
                <LinkOlistShipmentForm
                  orderId={order.id}
                  linked={!!existingInvoice.shipment.olistOrderId}
                />
              )}
            </>
          ) : (
            <>
              <p className="small">
                Nenhuma remessa do portal encontrada pela chave da NF-e deste
                pedido.
              </p>
              {registration ? (
                <LinkOlistShipmentForm
                  orderId={order.id}
                  linked={false}
                  create
                />
              ) : (
                <p className="notice">
                  {order.situacao === 2
                    ? "Este pedido está cancelado na Olist."
                    : "Para cadastrar, confira na Olist a NF-e emitida e o nome e o CPF/CNPJ do destinatário."}
                </p>
              )}
            </>
          )}
        </section>
      )}
      {list && (
        <section className="card">
          {!!list.items.length && (
            <OlistOrderResults
              key={listHref(offset)}
              onlyPending={importacao === "pendentes"}
              rows={list.items.map((item) => ({
                id: item.id,
                number: item.numeroPedido,
                href: listHref(offset, item.id),
                date: formatOlistOrderDate(item.dataCriacao),
                channel:
                  item.ecommerce?.canalVenda || item.ecommerce?.nome || "—",
                carrier: item.transportador?.nome || "—",
                status: olistOrderStatus(item.situacao),
                tracking: item.transportador?.codigoRastreamento || "—",
                cancelled: item.situacao === 2,
                imported: importedIds.has(String(item.id)),
              }))}
            />
          )}
          {!list.items.length && (
            <p role="status">
              {list.hasNext
                ? "Nenhum pedido corresponde aos filtros neste lote. Use Próxima para continuar a busca."
                : offset > 0
                  ? "Nenhum pedido corresponde aos filtros neste lote."
                  : "Nenhum pedido encontrado."}
            </p>
          )}
          {offset > 0 && (
            <Link
              className="button secondary"
              prefetch={false}
              href={listHref(Math.max(0, offset - list.pageSize))}
            >
              Anterior
            </Link>
          )}
          {list.hasNext && (
            <Link
              className="button secondary"
              prefetch={false}
              href={listHref(offset + list.pageSize)}
            >
              Próxima
            </Link>
          )}
        </section>
      )}
    </>
  );
}
