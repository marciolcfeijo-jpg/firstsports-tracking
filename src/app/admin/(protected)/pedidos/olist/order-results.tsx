"use client";

import Link from "next/link";
import { useState } from "react";
import { importSelectedOlistShipments } from "./actions";
import {
  isImportedOlistResult,
  olistImportBatchSize,
  olistImportLabels,
  type OlistImportStatus,
} from "./bulk-import-data";

type Row = {
  id: number;
  number: number;
  href: string;
  date: string;
  channel: string;
  carrier: string;
  status: string;
  tracking: string;
  cancelled: boolean;
  imported: boolean;
};

export function OlistOrderResults({
  rows,
  onlyPending,
}: {
  rows: Row[];
  onlyPending: boolean;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const [results, setResults] = useState<Record<number, OlistImportStatus>>({});
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [message, setMessage] = useState("");
  const isImported = ({ id, imported }: Row) =>
    imported || isImportedOlistResult(results[id]);
  const visibleRows = onlyPending
    ? rows.filter((row) => !isImported(row))
    : rows;
  const importable = visibleRows.filter(
    (row) => !row.cancelled && !isImported(row),
  );
  const allMarked =
    !!importable.length && importable.every(({ id }) => selected.includes(id));
  const completed = Object.values(results).filter(isImportedOlistResult).length;
  const pending = Object.keys(results).length - completed;

  async function importSelection() {
    if (progress || !selected.length) return;
    const ids = [...selected];
    setProgress({ done: 0, total: ids.length });
    setMessage("");
    try {
      for (
        let offset = 0;
        offset < ids.length;
        offset += olistImportBatchSize
      ) {
        const batch = await importSelectedOlistShipments(
          ids.slice(offset, offset + olistImportBatchSize),
        );
        setResults((previous) => ({
          ...previous,
          ...Object.fromEntries(
            batch.results.map(({ id, status }) => [id, status]),
          ),
        }));
        setSelected((previous) =>
          previous.filter(
            (id) =>
              !batch.results.some(
                (result) =>
                  result.id === id && isImportedOlistResult(result.status),
              ),
          ),
        );
        setProgress({ done: offset + batch.results.length, total: ids.length });
        if (batch.message) {
          setMessage(batch.message);
          break;
        }
      }
    } catch {
      setMessage(
        "A importação foi interrompida. Tente novamente com os pedidos pendentes.",
      );
    } finally {
      setProgress(undefined);
    }
  }

  return (
    <>
      <div className="actions mb-4">
        <button
          className="button"
          type="button"
          disabled={!selected.length || !!progress}
          onClick={importSelection}
        >
          Importar remessas selecionadas
          {selected.length ? " (" + selected.length + ")" : ""}
        </button>
      </div>
      {progress && (
        <p role="status">
          Processando {progress.done} de {progress.total} pedidos.
        </p>
      )}
      {!progress && (completed > 0 || pending > 0) && (
        <p role="status">
          {completed} concluído(s) · {pending} pendente(s)
        </p>
      )}
      {message && (
        <p className="notice" role="alert">
          {message}
        </p>
      )}
      {!visibleRows.length && (
        <p role="status">Nenhum pedido não importado neste lote.</p>
      )}
      {!!visibleRows.length && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    className="!w-4 !min-h-0 !p-0 h-4 accent-[var(--brand-purple-dark)]"
                    aria-label="Selecionar todos os pedidos disponíveis desta página"
                    checked={allMarked}
                    disabled={!!progress || !importable.length}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? importable.map(({ id }) => id)
                          : [],
                      )
                    }
                  />
                </th>
                <th>Pedido</th>
                <th>Data do pedido</th>
                <th>Canal</th>
                <th>Transportadora</th>
                <th>Situação na Olist</th>
                <th>Rastreio</th>
                <th>Importação</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <input
                      type="checkbox"
                      className="!w-4 !min-h-0 !p-0 h-4 accent-[var(--brand-purple-dark)]"
                      aria-label={"Selecionar pedido " + row.number}
                      checked={selected.includes(row.id)}
                      disabled={!!progress || row.cancelled || isImported(row)}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setSelected((previous) =>
                          checked
                            ? [...previous, row.id]
                            : previous.filter((id) => id !== row.id),
                        );
                      }}
                    />
                  </td>
                  <td>
                    <Link prefetch={false} href={row.href}>
                      {row.number}
                    </Link>
                  </td>
                  <td>{row.date}</td>
                  <td>{row.channel}</td>
                  <td>{row.carrier}</td>
                  <td>{row.status}</td>
                  <td>{row.tracking}</td>
                  <td>
                    {olistImportLabels[results[row.id]] ??
                      (row.imported ? "Já importada" : "—")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
