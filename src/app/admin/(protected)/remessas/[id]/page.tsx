import { olistPostalCode } from "@/lib/olist-postal";
import {
  TrackingAvailability,
  notFoundLabel,
  notFoundGuidance,
} from "@/components/tracking-availability";
import { SyncDiagnostics } from "@/components/sync-diagnostics";
import { syncDiagnosticSchema } from "@/lib/sync-diagnostic-data";
import { ShipmentRevisions } from "@/components/shipment-revisions";
import { TrackingOverview } from "@/components/tracking-overview";
import { TrackingHistory } from "@/components/tracking-history";
import { db } from "@/lib/db";
import { requirePageAdmin } from "@/lib/page-auth";
import { notFound } from "next/navigation";
import { dateOnly, dateTime, statusLabels } from "@/lib/status";
import { ShipmentActions } from "@/components/shipment-actions";
export default async function Detail({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requirePageAdmin();
  const s = await db.shipment.findUnique({
    where: { id: (await params).id },
    include: {
      order: { include: { customer: true } },
      carrier: true,
      seller: { select: { email: true } },
      invoices: true,
      events: { orderBy: { occurredAt: "desc" } },
      syncLogs: { orderBy: { createdAt: "desc" }, take: 20 },
      links: { orderBy: { createdAt: "desc" } },
    },
  });
  if (!s) notFound();
  const carriers = await db.carrier.findMany({
    select: { code: true, name: true, enabled: true },
    orderBy: { name: "asc" },
  });
  const postalCode = olistPostalCode(s);
  const isPostal = !!postalCode || s.carrier.code === "CORREIOS";
  const postalEnabled = carriers.some(
    (c) => c.code === "CORREIOS" && c.enabled,
  );
  const enabled = s.carrier.enabled && (!postalCode || postalEnabled);
  const sellerUsers = await db.adminUser.findMany({
    where: { OR: [{ active: true }, { id: s.sellerId || "" }] },
    select: { id: true, email: true, active: true },
    orderBy: { email: "asc" },
  });
  const sellers = sellerUsers.map((user) => ({ ...user, name: user.email }));
  const diagnosticRecords = await db.auditLog.findMany({
    where: { entityId: s.id, action: "SYNC_DIAGNOSTIC" },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, createdAt: true, snapshot: true },
  });
  const diagnosticEntries = diagnosticRecords.flatMap((record) => {
    const parsed = syncDiagnosticSchema.safeParse(record.snapshot);
    return parsed.success
      ? [
          {
            id: record.id,
            createdAt: record.createdAt.toISOString(),
            diagnostic: parsed.data,
          },
        ]
      : [];
  });
  const ambiguousIcaro =
    s.carrier.code === "ICARO" && s.lastSyncError === "AMBIGUOUS_INVOICE";
  const lastCarrierDiagnostic = diagnosticEntries.find(
    ({ diagnostic }) => diagnostic.phase === "carrier_request",
  );
  const icaroFreights =
    ambiguousIcaro &&
    lastCarrierDiagnostic?.diagnostic.response?.carrier === "ICARO"
      ? lastCarrierDiagnostic.diagnostic.response
      : undefined;
  const revisions = await db.auditLog.findMany({
    where: { entityId: s.id, action: "SHIPMENT_UPDATE" },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, createdAt: true, snapshot: true },
  });
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">Detalhes da remessa</div>
          <h1>Pedido {s.order.number}</h1>
          <p>
            {s.order.customer.name} · {s.destinationCity}/{s.destinationState}
          </p>
        </div>
        <span className={"badge " + s.status}>{statusLabels[s.status]}</span>
        <TrackingAvailability error={s.lastSyncError} />
      </div>
      <TrackingOverview
        orderNumber={s.order.number}
        invoices={s.invoices}
        status={s.status}
        estimatedDelivery={s.estimatedDelivery}
        deliveredAt={s.deliveredAt}
        events={s.events}
      />
      <div className="detail-grid">
        <div>
          <div className="card">
            <h3>Informações de transporte</h3>
            {s.olistOrderId && (
              <p className="small">
                Rastreio Olist
                {s.olistSalesChannel ? " · " + s.olistSalesChannel : ""}
                {s.olistTrackingCode ? " · " + s.olistTrackingCode : ""}
              </p>
            )}

            <dl className="data-list">
              <div>
                <dt>Vendedor / representante</dt>
                <dd>{s.seller?.email || "Sem vendedor"}</dd>
              </div>
              <div>
                <dt>Transportadora</dt>
                <dd>
                  {postalCode
                    ? "Correios (pedido Olist)"
                    : s.olistEnvios && s.carrier.code === "OLIST"
                      ? "Olist Envios"
                      : s.carrier.name}
                </dd>
              </div>
              <div>
                <dt>Previsão</dt>
                <dd>{dateOnly(s.estimatedDelivery)}</dd>
              </div>
              <div>
                <dt>Notas fiscais</dt>
                <dd>
                  {s.invoices
                    .map((i) => i.number + " / série " + i.series)
                    .join(", ")}
                </dd>
              </div>
              <div>
                <dt>Última atualização da API</dt>
                <dd>{dateTime(s.lastSyncedAt)}</dd>
              </div>
              <div>
                <dt>{isPostal ? "Código do objeto" : "CT-e"}</dt>
                <dd>
                  {(isPostal ? postalCode || s.trackingCode : s.cte) ||
                    "Não informado"}
                </dd>
              </div>
              <div>
                <dt>Consultas da transportadora</dt>
                <dd>{enabled ? "Habilitadas" : "Desabilitadas"}</dd>
              </div>
              <div>
                <dt>Última tentativa</dt>
                <dd>{dateTime(s.syncLogs[0]?.createdAt)}</dd>
              </div>
              <div>
                <dt>Falhas consecutivas</dt>
                <dd>{s.syncFailures}</dd>
              </div>
            </dl>
            {postalCode && !postalEnabled && (
              <p className="notice">
                Para consultar o histórico deste objeto, configure a API dos
                Correios e habilite Correios em Transportadoras. O status do
                pedido vem da Olist.
              </p>
            )}
            {s.lastSyncError && (
              <div className="error" role="alert">
                <strong>
                  {ambiguousIcaro
                    ? "Mais de um frete encontrado na Ícaro."
                    : s.lastSyncError === "NOT_FOUND"
                      ? notFoundLabel
                      : `Última falha registrada: ${s.lastSyncError}.`}
                </strong>{" "}
                Últimos dados preservados.
                {s.lastSyncError === "NOT_FOUND" && (
                  <p>
                    {postalCode
                      ? "A última consulta não retornou o histórico do objeto. Confira o código e o acesso à API dos Correios."
                      : notFoundGuidance}{" "}
                    Código: NOT_FOUND.
                  </p>
                )}
                {s.lastSyncError === "INTEGRATION_DISABLED" && (
                  <p className="!mb-0 !mt-2 !text-inherit">
                    {enabled
                      ? "As consultas estão habilitadas agora; clique em Atualizar rastreamento para obter um novo resultado."
                      : "A transportadora está desabilitada. Habilite as consultas em Transportadoras antes de tentar novamente."}
                  </p>
                )}
              </div>
            )}
          </div>
          {ambiguousIcaro && (
            <section className="card mb-4">
              <h2>Fretes retornados pela Ícaro</h2>
              {icaroFreights ? (
                <>
                  <p>
                    {icaroFreights.freightCount} fretes na consulta de{" "}
                    {dateTime(lastCarrierDiagnostic?.createdAt)}. Compare o
                    CT-e, as movimentações e a previsão com a consulta na
                    transportadora.
                  </p>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Frete</th>
                          <th>CT-e</th>
                          <th>Último status identificado</th>
                          <th>Última ocorrência</th>
                          <th>Previsão</th>
                        </tr>
                      </thead>
                      <tbody>
                        {icaroFreights.freights.map((freight, index) => (
                          <tr key={freight.id ?? index}>
                            <td>{freight.id ?? "—"}</td>
                            <td>{freight.cte ?? "—"}</td>
                            <td>
                              {statusLabels[freight.status]} ·{" "}
                              {dateTime(freight.statusAt)}
                            </td>
                            <td>{dateTime(freight.lastOccurrenceAt)}</td>
                            <td>{dateOnly(freight.forecast)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {icaroFreights.freightCount >
                    icaroFreights.freights.length && (
                    <p>
                      Exibindo {icaroFreights.freights.length} fretes da
                      consulta.
                    </p>
                  )}
                </>
              ) : (
                <p>
                  Clique em Atualizar rastreamento para consultar os detalhes
                  dos fretes.
                </p>
              )}
            </section>
          )}
          <ShipmentActions
            id={s.id}
            version={s.version}
            cte={s.cte}
            olistPostalCode={postalCode}
            trackingCode={s.trackingCode}
            estimatedDelivery={s.estimatedDelivery?.toISOString() || null}
            senderDocument={s.senderDocument}
            orderNumber={s.order.number}
            issuedAt={s.issuedAt.toISOString()}
            invoices={s.invoices}
            links={s.links.map((l) => ({
              id: l.id,
              expiresAt: l.expiresAt.toISOString(),
              revokedAt: l.revokedAt?.toISOString() || null,
            }))}
            name={s.order.customer.name}
            email={s.order.customer.email}
            city={s.destinationCity}
            state={s.destinationState}
            payerDocument={s.payerDocument}
            carrierCode={s.carrier.code}
            carriers={carriers}
            sellerId={s.sellerId}
            sellers={sellers}
            canTestContract={user.role === "ADMIN" && isPostal && enabled}
            canWrite={user.role !== "VIEWER"}
          />
          <ShipmentRevisions revisions={revisions} />
          {user.role !== "VIEWER" && (
            <SyncDiagnostics entries={diagnosticEntries} />
          )}
          <section className="card spaced">
            <h3>Tentativas de atualização</h3>
            {!s.syncLogs.length && (
              <p className="small">Nenhuma tentativa realizada.</p>
            )}
            {s.syncLogs.map((log) => (
              <div
                key={log.id}
                className="small py-2 border-b border-slate-100"
              >
                {dateTime(log.createdAt)} · {log.success ? "Sucesso" : log.code}{" "}
                · {log.durationMs} ms
              </div>
            ))}
          </section>
        </div>
        <aside className="card h-fit">
          <h3>Histórico completo da entrega</h3>
          <TrackingHistory events={s.events} />
        </aside>
      </div>
    </>
  );
}
