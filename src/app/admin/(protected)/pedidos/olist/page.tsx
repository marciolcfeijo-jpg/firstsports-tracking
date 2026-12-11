import Link from "next/link";
import { CarrierError } from "../../../../../../integrations/carriers/types";
import { db } from "@/lib/db";
import {
  getOlistOrder,
  listOlistOrders,
  olistPageSize,
  olistTrackingUrl,
} from "@/lib/olist";
import { olistAccessToken } from "@/lib/olist-connection";
import { requirePageAdmin } from "@/lib/page-auth";
import { HttpError, rateLimit } from "@/lib/security";

const route = "/admin/pedidos/olist";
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
  INVALID_OLIST_ORDER_ID: "Informe o ID numérico do pedido na Olist.",
};

export default async function OlistOrders({
  searchParams,
}: {
  searchParams: Promise<{
    offset?: string | string[];
    conexao?: string;
    pedido?: string | string[];
  }>;
}) {
  const admin = await requirePageAdmin(["ADMIN"]);
  const params = await searchParams;
  const offset =
    typeof params.offset === "string" ? Number(params.offset) : NaN;
  let list: Awaited<ReturnType<typeof listOlistOrders>> | undefined;
  let order: Awaited<ReturnType<typeof getOlistOrder>> | undefined;
  let failure: string | undefined;
  if (params.offset !== undefined || params.pedido !== undefined) {
    try {
      await rateLimit("olist:pedidos:" + admin.id, 20, 60);
      if (params.pedido !== undefined) {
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
          select: { shipmentId: true },
        })
      : null;
  const trackingUrl = olistTrackingUrl(order?.transportador?.urlRastreamento);

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Pedidos da Olist</h1>
          <p>
            Consulte notas fiscais e dados de expedição em modo somente leitura.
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
        <form method="post" action="/api/admin/olist/connect">
          <button className="button" type="submit">
            Conectar com a Olist
          </button>
        </form>
        {params.conexao === "ok" && (
          <p role="status">
            Olist autorizada. Clique em Listar pedidos para verificar a conexão.
          </p>
        )}
        {params.conexao === "inicio-falhou" && (
          <p className="notice" role="alert">
            Não foi possível iniciar a autorização. Confira OLIST_CLIENT_ID,
            OLIST_CLIENT_SECRET e APP_URL na hospedagem.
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
        <label htmlFor="olist-pedido">ID do pedido na Olist</label>
        <input
          id="olist-pedido"
          name="pedido"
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
          {existingInvoice && (
            <Link href={"/admin/remessas/" + existingInvoice.shipmentId}>
              Abrir remessa vinculada pela chave da NF-e
            </Link>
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
