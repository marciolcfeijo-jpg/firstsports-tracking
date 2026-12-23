import { Fragment } from "react";
import type { carrierPerformance } from "@/lib/carrier-performance";
import { RecoverOlist } from "./recover-olist";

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
  metrics: ReturnType<typeof carrierPerformance>[number]["metrics"];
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
      <td>
        {m.leadDays === null ? (
          "—"
        ) : (
          <>
            <strong>{rate.format(m.leadDays)} d</strong>
            <br />
            <span className="small">{count.format(m.leadCount)} entregas</span>
          </>
        )}
      </td>
    </tr>
  );
}
export function CarrierPerformance({
  groups,
  canRecover,
}: {
  canRecover?: boolean;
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
                "Lead time total",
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
        Lead time total é a média de dias corridos do pedido até a entrega
        confirmada, pelo calendário de São Paulo. Entregas no mesmo dia contam
        como zero. Datas ausentes ou invertidas ficam fora da média. A previsão
        não é necessária.
      </p>
      {canRecover && <RecoverOlist />}
    </section>
  );
}
