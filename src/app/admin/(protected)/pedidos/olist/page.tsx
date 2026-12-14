import { LinkOlistShipmentForm } from "./link-shipment-form";
import { OlistConnectButton } from "./connect-button";
import Link from "next/link";
import { CarrierError } from "../../../../../../integrations/carriers/types";
import { db } from "@/lib/db";
import {
  findOlistOrderByNumber,
  getOlistOrder,
  listOlistOrders,
  olistPageSize,
  olistOrderStatus,
  olistShipmentRegistration,
  olistTrackingUrl,
} from "@/lib/olist";
import { olistAccessToken } from "@/lib/olist-connection";
import { requirePageAdmin } from "@/lib/page-auth";
import { HttpError, rateLimit } from "@/lib/security";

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
  INVALID_OLIST_ORDER_ID: "Informe o ID numérico do pedido na Olist.",
};

export default async function OlistOrders({
  searchParams,
}: {
  searchParams: Promise<{
    offset?: string | string[];
    conexao?: string;
    vinculo?: string;
    pedido?: string | string[];
    numero?: string | string[];
  }>;
}) {
  const admin = await requirePageAdmin(["ADMIN"]);
  const params = await searchParams;
  const offset =
    typeof params.offset === "string" ? Number(params.offset) : NaN;
  let list: Awaited<ReturnType<typeof listOlistOrders>> | undefined;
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
        list = await listOlistOrders(offset, fetch, await olistAccessToken());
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
        <Link
          className="button secondary"
          prefetch={false}
          href={route + "?offset=0"}
        >
          Listar pedidos
        </Link>
      </div>
      <div className="card">
        <OlistConnectButton />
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
      {failure && (
        <p className="notice" role="alert">
          {failure}
        </p>
      )}
      {order && (
        <section className="card">
          <h2>Pedido {order.numeroPedido}</h2>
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
          {trackingUrl && (
            <p>
              <a href={trackingUrl} target="_blank" rel="noopener noreferrer">
                Acompanhar entrega
              </a>
            </p>
          )}
          {linkMessages.has(params.vinculo ?? "") && (
            <p role="status" className="notice">
              {linkMessages.get(params.vinculo ?? "")}
            </p>
          )}
          {existingInvoice ? (
            <>
              <p>
                <Link href={"/admin/remessas/" + existingInvoice.shipmentId}>
                  Abrir remessa da NF-e
                </Link>
              </p>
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
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Pedido</th>
                  <th>Canal</th>
                  <th>Transportadora</th>
                  <th>Situação na Olist</th>
                  <th>Rastreio</th>
                </tr>
              </thead>
              <tbody>
                {list.itens.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <Link
                        prefetch={false}
                        href={route + "?pedido=" + item.id}
                      >
                        {item.numeroPedido}
                      </Link>
                    </td>
                    <td>
                      {item.ecommerce?.canalVenda ||
                        item.ecommerce?.nome ||
                        "—"}
                    </td>
                    <td>{item.transportador?.nome || "—"}</td>
                    <td>{olistOrderStatus(item.situacao)}</td>
                    <td>{item.transportador?.codigoRastreamento || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!list.itens.length && <p>Nenhum pedido encontrado nesta página.</p>}
          {offset > 0 && (
            <Link
              className="button secondary"
              prefetch={false}
              href={route + "?offset=" + Math.max(0, offset - olistPageSize)}
            >
              Anterior
            </Link>
          )}
          {offset + olistPageSize < list.paginacao.total && (
            <Link
              className="button secondary"
              prefetch={false}
              href={route + "?offset=" + (offset + olistPageSize)}
            >
              Próxima
            </Link>
          )}
        </section>
      )}
    </>
  );
}
