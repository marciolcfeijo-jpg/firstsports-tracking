"use client";

import { useFormStatus } from "react-dom";
import { linkOlistShipment } from "./actions";

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button className="button" type="submit" disabled={pending}>
      {pending ? "Atualizando…" : label}
    </button>
  );
}

export function LinkOlistShipmentForm({
  orderId,
  linked,
  create = false,
}: {
  orderId: number;
  linked: boolean;
  create?: boolean;
}) {
  return (
    <form action={linkOlistShipment}>
      <input type="hidden" name="pedido" value={orderId} />
      {create && <input type="hidden" name="cadastrar" value="sim" />}
      <Submit
        label={
          create
            ? "Cadastrar remessa no portal"
            : linked
              ? "Atualizar rastreio da remessa"
              : "Vincular à remessa do portal"
        }
      />
    </form>
  );
}
