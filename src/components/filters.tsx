import { salesShipmentsWhere } from "@/lib/sales-portfolio";
import { db } from "@/lib/db";
import { statusLabels } from "@/lib/status";
import { deliveryAttentionLabels } from "@/lib/delivery-metrics";
export async function Filters({
  values,
  includeAttention = false,
  sellerId,
}: {
  values: Record<string, string>;
  includeAttention?: boolean;
  sellerId?: string;
}) {
  const carriers = await db.carrier.findMany({
    where: sellerId
      ? { shipments: { some: salesShipmentsWhere(sellerId) } }
      : undefined,
    select: { code: true, name: true },
    orderBy: { name: "asc" },
  });
  const sellerUsers = sellerId
    ? []
    : await db.adminUser.findMany({
        orderBy: { email: "asc" },
        select: { id: true, email: true, active: true },
      });
  const sellers = sellerUsers.map((user) => ({ ...user, name: user.email }));
  return (
    <form className="toolbar">
      {includeAttention && values.days && (
        <input type="hidden" name="days" value={values.days} />
      )}
      <input
        name="q"
        placeholder="Buscar pedido, nota ou cliente"
        defaultValue={values.q}
        aria-label="Buscar"
      />
      <select
        name="carrier"
        defaultValue={values.carrier || ""}
        aria-label="Transportadora"
      >
        <option value="">Todas as transportadoras</option>
        {carriers.map((c) => (
          <option key={c.code} value={c.code}>
            {c.name}
          </option>
        ))}
      </select>
      {!sellerId && (
        <select
          name="seller"
          defaultValue={values.seller || ""}
          aria-label="Vendedor / representante"
        >
          <option value="">Todos os vendedores</option>
          <option value="none">Sem vendedor</option>
          {sellers.map((seller) => (
            <option key={seller.id} value={seller.id}>
              {seller.name}
              {seller.active ? "" : " (inativo)"}
            </option>
          ))}
        </select>
      )}
      <select
        name="status"
        defaultValue={values.status || ""}
        aria-label="Status"
      >
        <option value="">Todos os status</option>
        {Object.entries(statusLabels).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <select
        name="tracking"
        defaultValue={values.tracking || ""}
        aria-label="Situação da consulta"
      >
        <option value="">Todas as situações de consulta</option>
        <option value="never">Sem tentativa registrada</option>
        <option value="never_missing_delivery">
          Sem tentativa e sem data de entrega
        </option>
        <option value="not_found">Não localizada na transportadora</option>
      </select>
      {includeAttention && (
        <select
          name="attention"
          defaultValue={values.attention || ""}
          aria-label="Indicador de entrega"
        >
          <option value="">Todos os indicadores</option>
          {Object.entries(deliveryAttentionLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      )}
      <input
        name="state"
        placeholder="UF"
        maxLength={2}
        defaultValue={values.state}
        aria-label="UF de destino"
        className="!min-w-16 !max-w-20"
      />
      <input
        type="date"
        name="from"
        defaultValue={values.from}
        aria-label="Emissão de"
      />
      <input
        type="date"
        name="to"
        defaultValue={values.to}
        aria-label="Emissão até"
      />
      <select
        name="sort"
        defaultValue={values.sort || "desc"}
        aria-label="Ordenação"
      >
        <option value="desc">Mais recentes</option>
        <option value="asc">Mais antigas</option>
      </select>
      <button className="button secondary">Filtrar</button>
    </form>
  );
}
