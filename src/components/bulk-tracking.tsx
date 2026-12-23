"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import type { BulkSummary } from "@/lib/bulk-sync";
import { useShipmentSelection } from "./shipment-selection";
const endpoint = "/api/admin/shipments/sync-pending";
export function BulkTracking({
  diagnosticIds,
}: { diagnosticIds?: string[] } = {}) {
  const diagnostic = diagnosticIds !== undefined;
  const selection = useShipmentSelection();
  const [summary, setSummary] = useState<BulkSummary | null>(null);
  const [running, setRunning] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const stop = useRef(false),
    mounted = useRef(true),
    working = useRef(false);
  const router = useRouter();
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    async function read() {
      if (working.current) return;
      try {
        const response = await fetch(endpoint, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.ok) {
          const data = await response.json();
          if (mounted.current && !working.current && !controller.signal.aborted)
            setSummary(
              diagnostic && data?.status === "DONE" && !data.diagnostic
                ? null
                : data,
            );
        }
      } catch {
        /* A failed status refresh never starts carrier calls. */
      }
    }
    void read();
    const timer = setInterval(() => void read(), 10000);
    return () => {
      mounted.current = false;
      stop.current = true;
      controller.abort();
      clearInterval(timer);
    };
  }, [diagnostic]);
  async function send(body: unknown): Promise<BulkSummary> {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.headers.get("content-type")?.includes("application/json"))
      throw new Error(
        "Não foi possível ler o retorno do servidor. Confira o progresso antes de retomar.",
      );
    const data = await response.json();
    if (!response.ok)
      throw new Error(data.error || "Não foi possível atualizar as remessas.");
    return data;
  }
  async function finish() {
    if (
      !summary ||
      working.current ||
      !window.confirm(
        "Encerrar este lote? As remessas pendentes continuam disponíveis para outro lote. As atualizações salvas serão mantidas.",
      )
    )
      return;
    working.current = true;
    setFinishing(true);
    setError("");
    try {
      setSummary(await send({ action: "finish", runId: summary.runId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao encerrar o lote.");
    } finally {
      working.current = false;
      setFinishing(false);
    }
  }
  async function update(
    retrySuspended = false,
    shipmentIds?: string[],
    singleRound = false,
  ) {
    if (working.current) return;
    if (
      diagnostic &&
      !shipmentIds &&
      (!summary?.diagnostic || summary.status === "DONE")
    )
      return;
    working.current = true;
    stop.current = false;
    setRunning(true);
    selection?.setBusy(true);
    setStopping(false);
    setError("");
    try {
      let current =
        summary && summary.status !== "DONE" && !retrySuspended && !shipmentIds
          ? summary
          : await send(
              retrySuspended && summary
                ? { action: "retry", runId: summary.runId }
                : {
                    action: diagnostic ? "diagnostic" : "start",
                    ...(shipmentIds ? { shipmentIds } : {}),
                  },
            );
      if (mounted.current) setSummary(current);
      while (!stop.current && current.status !== "DONE") {
        current = await send({
          action: "next",
          runId: current.runId,
          probesOnly: retrySuspended,
        });
        if (mounted.current) setSummary(current);
        if (current.status === "PAUSED") break;
        if (singleRound) {
          stop.current = true;
          break;
        }
        if (current.status !== "DONE" && !stop.current)
          await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (stop.current && current.status !== "DONE") {
        current = await send({ action: "pause", runId: current.runId });
        if (mounted.current) setSummary(current);
      }
      if (mounted.current) router.refresh();
    } catch (e) {
      if (mounted.current) {
        setError(
          e instanceof Error
            ? e.message
            : "Falha na atualização. Você pode retomar o lote.",
        );
        router.refresh();
      }
    } finally {
      working.current = false;
      if (mounted.current) {
        selection?.setBusy(false);
        setRunning(false);
        setStopping(false);
      }
    }
  }
  const open = summary && summary.status !== "DONE";
  if (diagnostic && open && !summary.diagnostic)
    return (
      <p className="notice">
        Há outro lote em andamento.{" "}
        <Link href="/admin/remessas">
          Conclua ou encerre o lote em Remessas
        </Link>{" "}
        antes de iniciar esta seleção.
      </p>
    );
  const suspended = summary
    ? Math.max(0, summary.remaining - summary.eligible)
    : 0;
  const stats = Object.entries(summary?.stats ?? {});
  const detailed = stats.reduce((n, [, v]) => n + v.succeeded + v.failed, 0);
  const checkLabel = running
    ? "Atualizando remessas…"
    : open
      ? "Retomar atualização do lote"
      : "Atualizar pendentes em massa";
  return (
    <section className="card !mb-6" aria-labelledby="bulk-tracking-title">
      <h3 id="bulk-tracking-title">Atualização de rastreamento em massa</h3>
      <p className="small !mb-4">
        {diagnostic ? (
          <>
            Apenas entregas da Olist sem data confirmada, com NF, código e
            consulta habilitada e vencida. Marque linhas na tabela ou atualize
            todas as páginas filtradas. Casos sem previsão apenas ficam de fora.{" "}
            {open && (
              <strong>
                Retomar continua o lote original, mesmo se os filtros mudaram.
              </strong>
            )}
          </>
        ) : (
          <>
            A fila geral inclui remessas abertas com consulta vencida,
            independentemente dos filtros. Para testar um grupo menor, selecione
            até 50 remessas nesta página. A seleção também aceita entregas da
            Olist sem data confirmada, com NF, código de rastreio e consulta
            vencida e habilitada.
          </>
        )}
      </p>
      <div className="actions">
        {diagnostic && !open ? (
          <button
            className="button"
            disabled={
              !diagnosticIds.length ||
              running ||
              finishing ||
              diagnosticIds.length > 5000
            }
            onClick={() => {
              if (
                window.confirm(
                  "Atualizar " +
                    diagnosticIds.length +
                    " remessas elegíveis de todas as páginas filtradas? Mantenha a tela aberta.",
                )
              )
                void update(false, diagnosticIds);
            }}
          >
            Atualizar todas as filtradas ({diagnosticIds.length})
          </button>
        ) : (
          <button
            className="button"
            disabled={
              running ||
              finishing ||
              !!summary?.busy ||
              !!(open && summary.remaining > 0 && !summary.eligible)
            }
            onClick={() => update()}
          >
            <RefreshCw size={16} aria-hidden="true" />
            {checkLabel}
          </button>
        )}
        {(!diagnostic || open) && !running && (
          <button
            className="button secondary"
            disabled={
              finishing || !!summary?.busy || !!(open && !summary.eligible)
            }
            onClick={() => update(false, undefined, true)}
          >
            {open ? "Processar até 3 da fila" : "Testar até 3 pendentes"}
          </button>
        )}
        {selection && !open && (
          <button
            className="button secondary"
            disabled={!selection.selected.length || running || !!summary?.busy}
            onClick={() => update(false, [...selection.selected])}
          >
            Atualizar selecionadas ({selection.selected.length})
          </button>
        )}
        {diagnostic && diagnosticIds.length > 5000 && (
          <p>Refine os filtros para até 5.000 remessas por lote.</p>
        )}
        {running && (
          <button
            className="button secondary"
            disabled={stopping}
            onClick={() => {
              stop.current = true;
              setStopping(true);
            }}
          >
            {stopping ? "Pausando…" : "Pausar após esta rodada"}
          </button>
        )}
        {!running && open && (
          <button
            className="button secondary"
            disabled={summary.busy || finishing}
            onClick={finish}
          >
            {finishing ? "Encerrando…" : "Encerrar lote"}
          </button>
        )}
      </div>
      {running && (
        <p className="small !mt-3">
          Mantenha a página aberta. Cada rodada consulta até três remessas e
          salva os resultados.
        </p>
      )}
      {summary && (
        <div role="status" aria-live="polite" className="small spaced">
          <p>
            <strong>
              {summary.selectedCount
                ? `Seleção de ${summary.selectedCount} remessas`
                : "Todas as pendentes"}
            </strong>{" "}
            ·{" "}
            {!open
              ? "Atualização encerrada."
              : running || summary.busy
                ? "Em andamento"
                : !summary.eligible && suspended
                  ? "Pausado por falhas"
                  : "Aguardando retomada"}
          </p>
          {summary.total === 0 ? (
            <p>Nenhuma remessa pendente de checagem neste lote.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {(
                  [
                    ["Atualizadas", summary.succeeded],
                    ["Com erro", summary.failed],
                    [
                      open ? "Na fila" : "Pendentes sem suspensão",
                      summary.eligible,
                    ],
                    [
                      open ? "Suspensas" : "Pendentes que ficaram suspensas",
                      suspended,
                    ],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="rounded-xl bg-violet-50 p-3">
                    <span>{label}</span>
                    <strong
                      className={`block text-xl ${label === "Com erro" && value ? "text-red-700" : ""}`}
                    >
                      {value.toLocaleString("pt-BR")}
                    </strong>
                  </div>
                ))}
              </div>
              <p className="!mt-3">
                {summary.processed.toLocaleString("pt-BR")} consultas realizadas
                · {summary.total.toLocaleString("pt-BR")} remessas na fila
                inicial. Outras atualizações podem reduzir a fila.
              </p>
              {open && !running && !summary.busy && (
                <p>
                  {!summary.remaining
                    ? "A fila está vazia. Encerre este lote para iniciar outro."
                    : !summary.eligible
                      ? "Todas as remessas restantes estão suspensas. Corrija as falhas ou encerre o lote para liberar uma nova seleção."
                      : "Retome a fila disponível ou encerre o lote para iniciar uma nova seleção. Os prazos das próximas consultas serão mantidos."}
                </p>
              )}
              {stats.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <caption className="text-left font-bold">
                      Resultados por transportadora cadastrada
                    </caption>
                    <thead>
                      <tr>
                        <th>Transportadora</th>
                        <th>Sucessos</th>
                        <th>Erros</th>
                        <th>Motivos</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.map(([carrier, v]) => {
                        const invalidId =
                          v.lastInvalidAlfaId ?? v.lastInvalidOlistId;
                        return (
                          <tr key={carrier}>
                            <th scope="row">{carrier}</th>
                            <td>{v.succeeded}</td>
                            <td>{v.failed}</td>
                            <td>
                              {Object.entries(v.reasons)
                                .sort((a, b) => b[1] - a[1])
                                .map(([code, n]) => `${code} (×${n})`)
                                .join(" · ") || "—"}
                              {invalidId && (
                                <div className="mt-1">
                                  <Link
                                    className="underline"
                                    prefetch={false}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    href={`/admin/remessas/${encodeURIComponent(invalidId)}`}
                                  >
                                    Ver última remessa com resposta incompatível
                                    da {carrier}
                                  </Link>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {summary.processed > detailed && (
                <p>
                  {summary.processed - detailed} consultas anteriores sem
                  detalhamento por transportadora.
                </p>
              )}
              {Object.entries(summary.errors).map(([carrier, code]) => (
                <p key={carrier} className="notice">
                  <strong>{carrier}</strong> ·{" "}
                  {code === "INVALID_ALFA_RESPONSE"
                    ? "A ALFA devolveu uma resposta incompatível. Verifique o diagnóstico de uma remessa antes de retestar."
                    : code === "INVALID_OLIST_ENVIOS_RESPONSE"
                      ? "A Olist foi suspensa após falhas repetidas. Confira a última remessa com resposta incompatível antes de retestar."
                      : code === "AUTH_FAILED"
                        ? "Confira as credenciais."
                        : code === "RATE_LIMITED"
                          ? "Aguarde a renovação do limite de consultas."
                          : "Confira o último erro antes de retestar."}{" "}
                  ({code})
                </p>
              ))}
            </>
          )}
        </div>
      )}
      {!running && open && suspended > 0 && (
        <div className="actions !mt-3">
          <button
            className="button secondary"
            disabled={summary.busy || finishing}
            onClick={() => update(true, undefined, true)}
          >
            Retestar transportadoras suspensas
          </button>
          <span className="small">
            Até 3 transportadoras por rodada, uma remessa por transportadora.
            Uma resposta incompatível isolada da ALFA ou da Olist não suspende a
            fila.
          </span>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
