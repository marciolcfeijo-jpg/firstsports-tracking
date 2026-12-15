"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { getOlistOrder } from "@/lib/olist";
import {
  importedOlistOrderIds,
  registerOrLinkOlistShipment,
} from "@/lib/olist-import";
import { olistAccessToken } from "@/lib/olist-connection";
import { HttpError, rateLimit } from "@/lib/security";
import { CarrierError } from "../../../../../../integrations/carriers/types";
import {
  olistImportBatchSize,
  type OlistImportStatus,
} from "./bulk-import-data";

function importError(error: unknown): OlistImportStatus {
  return (error instanceof HttpError && error.status === 409) ||
    (error instanceof Error && "code" in error && error.code === "P2002")
    ? "conflito"
    : "erro";
}

export async function linkOlistShipment(form: FormData) {
  const actor = await requireAdmin(["ADMIN"]);
  const id = Number(form.get("pedido"));
  if (!Number.isSafeInteger(id) || id <= 0) redirect("/admin/pedidos/olist");

  let result: string;
  try {
    await rateLimit("olist:vinculo:" + actor.id, 20, 60);
    const order = await getOlistOrder(id, fetch, await olistAccessToken());
    result = await registerOrLinkOlistShipment(
      order,
      actor.id,
      form.get("cadastrar") === "sim",
    );
  } catch (error) {
    result = importError(error);
  }
  if (result === "ok" || result === "cadastrada")
    revalidatePath("/admin/pedidos");
  redirect(
    "/admin/pedidos/olist?" +
      new URLSearchParams({ pedido: String(id), vinculo: result }),
  );
}

export async function importSelectedOlistShipments(ids: number[]) {
  const actor = await requireAdmin(["ADMIN"]);
  const results: { id: number; status: OlistImportStatus }[] = [];
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > olistImportBatchSize ||
    ids.some((id) => !Number.isSafeInteger(id) || id <= 0)
  )
    return { results, message: "Seleção de pedidos inválida." };

  let message: string | undefined;
  try {
    await rateLimit("olist:importacao-em-massa:" + actor.id, 24, 60);
    const imported = await importedOlistOrderIds(ids);
    let token: Awaited<ReturnType<typeof olistAccessToken>>;
    for (const id of new Set(ids)) {
      if (imported.has(String(id))) {
        results.push({ id, status: "ja-importada" });
        continue;
      }
      try {
        token ??= await olistAccessToken();
        const order = await getOlistOrder(id, fetch, token);
        const status =
          order.situacao === 2
            ? "cancelado"
            : await registerOrLinkOlistShipment(order, actor.id, true, true);
        results.push({ id, status });
      } catch (error) {
        if (
          error instanceof CarrierError &&
          [
            "AUTH_FAILED",
            "OLIST_TOKEN_MISSING",
            "OLIST_RECONNECT",
            "RATE_LIMITED",
          ].includes(error.code)
        )
          throw error;
        results.push({ id, status: importError(error) });
      }
    }
  } catch (error) {
    message =
      (error instanceof HttpError && error.status === 429) ||
      (error instanceof CarrierError && error.code === "RATE_LIMITED")
        ? "Aguarde um minuto e tente novamente com os pedidos pendentes."
        : "A importação foi interrompida. Confira a conexão com a Olist e tente novamente.";
  }
  if (results.some(({ status }) => status === "ok" || status === "cadastrada"))
    revalidatePath("/admin/pedidos");
  return { results, message };
}
