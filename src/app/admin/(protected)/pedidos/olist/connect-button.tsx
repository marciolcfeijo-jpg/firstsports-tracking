"use client";

import { useState } from "react";

export function OlistConnectButton({ envios = false }: { envios?: boolean }) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");

  async function connect() {
    setFailure("");
    setPending(true);
    try {
      // A fetch POST sends Origin even with our no-referrer policy. Navigate
      // only after the server sets the OAuth state cookie.
      const response = await fetch(
        "/api/admin/olist/connect" + (envios ? "?servico=envios" : ""),
        {
          method: "POST",
        },
      );
      const data = await response.json();
      if (response.ok && typeof data.url === "string") {
        const url = new URL(data.url);
        if (
          url.origin ===
          (envios
            ? "https://accounts.olist.com"
            : "https://accounts.tiny.com.br")
        ) {
          window.location.assign(url.href);
          return;
        }
      }
      setFailure(
        typeof data.error === "string"
          ? data.error
          : "Não foi possível abrir a autorização da Olist.",
      );
    } catch {
      setFailure("Não foi possível iniciar a autorização. Tente novamente.");
    }
    setPending(false);
  }

  return (
    <>
      <button
        className="button"
        type="button"
        disabled={pending}
        onClick={connect}
      >
        {pending
          ? "Abrindo a Olist…"
          : envios
            ? "Conectar Olist Envios"
            : "Conectar com a Olist"}
      </button>
      {failure && (
        <p className="notice" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}
