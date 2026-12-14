"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { getOlistOrder } from "@/lib/olist";
import { registerOrLinkOlistShipment } from "@/lib/olist-import";
import { olistAccessToken } from "@/lib/olist-connection";
import { HttpError, rateLimit } from "@/lib/security";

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
    result =
      (error instanceof HttpError && error.status === 409) ||
      (error instanceof Error && "code" in error && error.code === "P2002")
        ? "conflito"
        : "erro";
  }
  if (result === "ok" || result === "cadastrada")
    revalidatePath("/admin/pedidos");
  redirect(
    "/admin/pedidos/olist?" +
      new URLSearchParams({ pedido: String(id), vinculo: result }),
  );
}
