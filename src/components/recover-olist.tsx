"use client";
import { useRef, useState, useEffect } from "react";
import { useRouter } from "next/navigation";
export function RecoverOlist() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [message, setMessage] = useState("");
  const stop = useRef(false);
  const cursor = useRef({ offset: 0, count: 0 });
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );
  async function recover() {
    if (
      !cursor.current.offset &&
      !window.confirm(
        "Buscar nomes de transportadoras e datas dos pedidos em todo o histórico da Olist, independentemente dos filtros?",
      )
    )
      return;
    stop.current = false;
    setBusy(true);
    setMessage("Buscando pedidos da Olist…");
    try {
      while (!stop.current) {
        const response = await fetch("/api/admin/olist/performance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ offset: cursor.current.offset }),
        });
        const result = await response.json();
        if (!response.ok)
          throw new Error(
            result.error || "Não foi possível consultar a Olist.",
          );
        cursor.current.offset = result.next;
        cursor.current.count += result.updated;
        setMessage(
          (result.done ? "Concluído. " : "") +
            result.next +
            " de " +
            result.total +
            " pedidos consultados. " +
            cursor.current.count +
            " remessas complementadas.",
        );
        if (result.done) {
          cursor.current = { offset: 0, count: 0 };
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Falha ao buscar pedidos.");
    } finally {
      setPaused(cursor.current.offset > 0);
      setBusy(false);
      router.refresh();
    }
  }
  return (
    <div className="spaced">
      <p className="small">
        Para identificar transportadoras antigas, complete os dados de todos os
        pedidos vinculados à Olist. Mantenha esta página aberta. O rastreamento
        permanece inalterado.
      </p>
      <button
        className="button secondary"
        onClick={() => {
          if (busy) stop.current = true;
          else void recover();
        }}
      >
        {busy
          ? "Pausar após esta página"
          : paused
            ? "Retomar busca"
            : "Completar histórico da Olist"}
      </button>
      <p role="status" className="small">
        {message}
      </p>
    </div>
  );
}
