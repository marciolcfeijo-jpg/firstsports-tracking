import { BulkTracking } from "@/components/bulk-tracking";
import {
  ShipmentSelection,
  ShipmentCheckbox,
  SelectPageCheckbox,
} from "@/components/shipment-selection";
import Link from "next/link";
import { db } from "@/lib/db";
import { shipmentWhere } from "@/lib/filters";
import { requirePageAdmin } from "@/lib/page-auth";
import { dateOnly, dateTime } from "@/lib/status";
import { olistPostalCode } from "@/lib/olist-postal";
import { diagnose, missingLabels, syncLabels } from "@/lib/missing-comparison";

export default async function MissingComparison({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const user = await requirePageAdmin();
  const canUpdate = user.role === "ADMIN" || user.role === "OPERATOR";
  const { missing, sync, page, ...filters } = await searchParams;
  delete filters.timing;
  const query = new URLSearchParams(filters);
  const pendingQuery = new URLSearchParams(query);
  pendingQuery.set("status", "DELIVERED");
  pendingQuery.set("tracking", "never_missing_delivery");

  const rows = await db.shipment.findMany({
    where: {
      AND: [
        shipmentWhere(query),
        {
          status: "DELIVERED",
          OR: [{ estimatedDelivery: null }, { deliveredAt: null }],
        },
      ],
    },
    orderBy: [
      { updatedAt: filters.sort === "asc" ? "asc" : "desc" },
      { id: "asc" },
    ],
    select: {
      id: true,
      estimatedDelivery: true,
      deliveredAt: true,
      nextSyncAt: true,
      lastSyncedAt: true,
      lastSyncError: true,
      syncLogs: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { success: true, code: true, createdAt: true },
      },
      order: { select: { number: true } },
      invoices: { select: { number: true, series: true } },
      carrier: { select: { name: true, code: true, enabled: true } },
      olistTrackingCode: true,
      olistEnvios: true,
      trackingCode: true,
    },
  });
  const all = rows.map((row) => ({ ...row, ...diagnose(row) }));
  const pendingCount = all.filter(
    (r) => r.sync === "never" && !r.deliveredAt,
  ).length;
  const matched = all.filter(
    (row) =>
      (!missing || missing === row.missing) && (!sync || sync === row.sync),
  );
  const pages = Math.max(1, Math.ceil(matched.length / 50));
  const current = Math.min(pages, Math.max(1, parseInt(page, 10) || 1));
  const now = new Date();
  const visible = matched.slice((current - 1) * 50, current * 50);
  const eligible = new Set(
    matched
      .filter(
        (r) =>
          r.carrier.code === "OLIST" &&
          r.carrier.enabled &&
          !r.deliveredAt &&
          r.invoices.length &&
          r.olistTrackingCode?.trim() &&
          r.nextSyncAt <= now,
      )
      .map((r) => r.id),
  );
  const pageIds = visible.map((r) => r.id).filter((id) => eligible.has(id));
  function href(n: number) {
    const params = new URLSearchParams(query);
    if (missing) params.set("missing", missing);
    if (sync) params.set("sync", sync);
    params.set("page", String(n));
    return "/admin/sem-comparacao?" + params;
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Entregas sem comparação de prazo</h1>
          <p>
            {all.length.toLocaleString("pt-BR")} remessas entregues com datas
            incompletas nos filtros do painel.
          </p>
        </div>
        <Link href={"/admin?" + query}>Voltar ao painel</Link>
      </div>
      <section className="card mb-4">
        <p>
          O status entregue pode vir da importação da Olist sem a data efetiva.
          Uma consulta bem-sucedida indica que o rastreio foi atualizado, mas a
          data ausente ainda pode estar disponível na origem.
        </p>
        {pendingCount > 0 && (
          <p className="mb-4">
            <Link
              className="shipment-order-link"
              href={"/admin/remessas?" + pendingQuery}
            >
              Ver em Remessas todas as entregas sem tentativa e sem data
              confirmada ({pendingCount}) →
            </Link>
          </p>
        )}
        <div className="table-wrap mb-4">
          <table>
            <thead>
              <tr>
                <th>Motivo</th>
                {Object.values(syncLabels).map((label) => (
                  <th key={label}>{label}</th>
                ))}
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(missingLabels).map(([key, label]) => {
                const subset = all.filter((r) => r.missing === key);
                return (
                  <tr key={key}>
                    <th>{label}</th>
                    {Object.keys(syncLabels).map((s) => (
                      <td key={s}>
                        {subset.filter((r) => r.sync === s).length}
                      </td>
                    ))}
                    <td>
                      <strong>{subset.length}</strong>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <form className="orders-filters">
          {Object.entries(filters).map(([key, value]) => (
            <input key={key} type="hidden" name={key} value={value} />
          ))}
          <label className="field">
            Dados ausentes
            <select name="missing" defaultValue={missing}>
              <option value="">Todos os motivos</option>
              {Object.entries(missingLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label} ({all.filter((r) => r.missing === key).length})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Rastreamento
            <select name="sync" defaultValue={sync}>
              <option value="">Todas as situações</option>
              {Object.entries(syncLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label} ({all.filter((r) => r.sync === key).length})
                </option>
              ))}
            </select>
          </label>
          <button className="button">Filtrar</button>
          <Link href={"/admin/sem-comparacao?" + query}>Limpar seleção</Link>
        </form>
        <p className="small">
          Os números nas opções consideram todas as remessas acima. Combine os
          dois filtros para cruzar os dados.
        </p>
      </section>
      <ShipmentSelection
        ids={pageIds}
        key={JSON.stringify([
          query.toString(),
          missing,
          sync,
          current,
          pageIds,
        ])}
      >
        {canUpdate && <BulkTracking diagnosticIds={[...eligible]} />}
        <h2>
          {matched.length.toLocaleString("pt-BR")} remessas · página {current}{" "}
          de {pages}
        </h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {canUpdate && (
                  <th>
                    <SelectPageCheckbox />
                  </th>
                )}
                {[
                  "Pedido / NF",
                  "Rastreio",
                  "Dados ausentes",
                  "Previsão",
                  "Entrega",
                  "Última tentativa",
                  "Último sucesso",
                ].map((title) => (
                  <th key={title}>{title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const last = r.syncLogs[0];
                return (
                  <tr key={r.id}>
                    {canUpdate && (
                      <td>
                        {eligible.has(r.id) ? (
                          <ShipmentCheckbox
                            id={r.id}
                            label={"Selecionar pedido " + r.order.number}
                          />
                        ) : (
                          "—"
                        )}
                      </td>
                    )}
                    <td>
                      <Link
                        className="shipment-order-link"
                        href={"/admin/remessas/" + r.id}
                      >
                        {r.order.number} →
                      </Link>
                      <br />
                      {r.invoices
                        .map((i) => i.number + " / " + i.series)
                        .join(", ") || "Sem NF"}
                    </td>
                    <td>
                      {olistPostalCode(r)
                        ? "Correios (Olist)"
                        : r.carrier.code === "OLIST"
                          ? "Olist Envios"
                          : r.carrier.name}
                      <br />
                      {(r.carrier.code === "OLIST"
                        ? r.olistTrackingCode
                        : r.trackingCode) || "Sem código"}
                      {!r.carrier.enabled && " · Consultas desativadas"}
                    </td>
                    <td>{missingLabels[r.missing]}</td>
                    <td>{dateOnly(r.estimatedDelivery)}</td>
                    <td>{dateOnly(r.deliveredAt)}</td>
                    <td>
                      {syncLabels[r.sync]}
                      {last && (
                        <>
                          <br />
                          {dateTime(last.createdAt)}
                        </>
                      )}
                      {r.sync === "failed" && (
                        <div>{last?.code || r.lastSyncError}</div>
                      )}
                    </td>
                    <td>{dateTime(r.lastSyncedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <nav className="page-heading spaced">
          {current > 1 && <Link href={href(current - 1)}>← Anterior</Link>}
          {current < pages && <Link href={href(current + 1)}>Próxima →</Link>}
        </nav>
      </ShipmentSelection>
    </>
  );
}
