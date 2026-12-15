import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import {
  olistAuthorizationUrl,
  olistEnviosStateCookie,
  olistStateCookie,
} from "@/lib/olist-oauth";
import { checkOrigin, HttpError, noStore, rateLimit } from "@/lib/security";

function failure(status: number, message: string) {
  return NextResponse.json({ error: message }, { status, headers: noStore });
}

export async function POST(request: Request) {
  try {
    checkOrigin(request);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return failure(
      403,
      "Abra o portal pelo endereço HTTPS configurado em APP_URL na Vercel.",
    );
  }

  const envios = new URL(request.url).searchParams.get("servico") === "envios";
  const verifier = envios ? randomBytes(48).toString("base64url") : undefined;
  const state = randomBytes(32).toString("base64url");
  let url: URL;
  try {
    url = olistAuthorizationUrl(state, verifier);
  } catch {
    return failure(
      503,
      envios
        ? "Confira OLIST_ENVIOS_CLIENT_ID, OLIST_ENVIOS_CLIENT_SECRET e APP_URL na Vercel."
        : "Confira OLIST_CLIENT_ID, OLIST_CLIENT_SECRET e APP_URL no ambiente Production da Vercel e faça um novo deploy.",
    );
  }

  try {
    const admin = await requireAdmin(["ADMIN"]);
    await rateLimit("olist:connect:" + admin.id, 10, 60);
    const response = NextResponse.json({ url: url.href }, { headers: noStore });
    response.cookies.set(
      envios ? olistEnviosStateCookie : olistStateCookie,
      [state, admin.id, verifier].filter(Boolean).join("."),
      {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: 600,
      },
    );
    return response;
  } catch (error) {
    if (error instanceof HttpError) {
      const message =
        error.status === 429
          ? "Aguarde um minuto antes de tentar conectar novamente."
          : "Entre novamente no portal com uma conta de administrador.";
      return failure(error.status, message);
    }
    return failure(
      500,
      "O portal encontrou um erro interno antes de abrir a Olist. Tente novamente.",
    );
  }
}
