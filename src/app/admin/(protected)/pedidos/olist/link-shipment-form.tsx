"use client";

import { useFormStatus } from "react-dom";
import { linkOlistShipment } from "./actions";

function Submit({ linked }: { linked: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button className="button" type="submit" disabled={pending}>
      {pending
        ? "Atualizando…"
        : linked
          ? "Atualizar rastreio da remessa"
          : "Vincular à remessa do portal"}
    </button>
  );
}

export function LinkOlistShipmentForm({
  orderId,
  linked,
}: {
  orderId: number;
  linked: boolean;
}) {
  return (
    <form action={linkOlistShipment}>
      <input type="hidden" name="pedido" value={orderId} />
      <Submit linked={linked} />
    </form>
  );
}
