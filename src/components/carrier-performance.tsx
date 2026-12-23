import { Fragment } from "react";
import type { carrierPerformance } from "@/lib/carrier-performance";
import type { DeliveryMetrics } from "@/lib/delivery-metrics";

const count = new Intl.NumberFormat("pt-BR");
const rate = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
function Row({
  name,
  metrics: m,
  service = false,
}: {
  name: string;
  metrics: DeliveryMetrics;
  service?: boolean;
}) {
  return (
    <tr className={service ? "carrier-service" : undefined}>
      <th scope="row">
        {service ? "↳ " : ""}
        {name}
      </th>
      <td>{count.format(m.total)}</td>
      <td>{count.format(m.open)}</td>
      <td>{count.format(m.delivered)}</td>
      <td>{count.format(m.early + m.onDay)}</td>
      <td>{count.format(m.after)}</td>
      <td>{count.format(m.unclassified)}</td>
      <td>
        {m.onTimeRate === null ? (
          "—"
        ) : (
          <>
            <strong>{rate.format(m.onTimeRate)}%</strong>
            <progress
              value={m.onTimeRate}
              max={100}
              aria-label={"Pontualidade de " + name}
            />
          </>
        )}
      </td>
    </tr>
  );
}
export function CarrierPerformance({
  groups,
}: {
  groups: ReturnType<typeof carrierPerformance>;
}) {
  if (!groups.length) return null;
  return (
    <section className="card spaced carrier-performance">
      <h2>Desempenho por transportadora</h2>
      <p className="small mb-4">
        Para comparar apenas o e-commerce da Olist, selecione Olist no filtro de
        transportadora. As linhas recuadas detalham o total dos Correios.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {[
                "Transportadora",
                "Remessas",
                "Em aberto",
                "Entregues",
                "No prazo",
                "Com atraso",
                "Sem comparação",
                "Pontualidade",
              ].map((title) => (
                <th key={title} scope="col">
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.name}>
                <Row {...g} />
                {g.services.map((item) => (
                  <Row key={item.name} {...item} service />
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small mt-3">
        Pontualidade é a parcela entregue até o dia previsto entre as entregas
        com as duas datas. O traço indica que nenhuma entrega pôde ser
        comparada.
      </p>
      <p className="small">
        A identificação usa o nome informado pela Olist ou o rastreio direto dos
        Correios. Remessas antigas sem identificação ficam separadas até que a
        importação informe a transportadora.
      </p>
    </section>
  );
}
