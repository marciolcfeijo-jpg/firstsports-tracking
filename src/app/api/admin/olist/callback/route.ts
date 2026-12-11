import { type NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { saveOlistConnection } from "@/lib/olist-connection";
import {
  exchangeOlistToken,
  olistOrdersPage,
  olistStateCookie,
} from "@/lib/olist-oauth";
import { noStore, secretMatches } from "@/lib/security";

async function completeAuthorization(request: NextRequest) {
  let failure = "sessao-invalida";
  try {
    const admin = await requireAdmin(["ADMIN"]);
    const { searchParams } = request.nextUrl;
    const state = searchParams.get("state");
    const expected = request.cookies.get(olistStateCookie)?.value;

    if (!state || !expected || !secretMatches(state + "." + admin.id, expected))
      return "estado-invalido";
    if (searchParams.has("error")) return "olist-recusou";
    const code = searchParams.get("code");
    if (!code || code.length > 2048) return "codigo-ausente";

    failure = "troca-token-falhou";
    const credentials = await exchangeOlistToken({ code });
    failure = "salvar-conexao-falhou";
    await saveOlistConnection(credentials);
    return "ok";
  } catch {
    // Return only the current stage. Provider responses and secrets stay server-side.
    return failure;
  }
}

export async function GET(request: NextRequest) {
  const result = new URL(olistOrdersPage, request.url);
  result.searchParams.set("conexao", await completeAuthorization(request));
  const response = NextResponse.redirect(result, {
    status: 303,
    headers: noStore,
  });
  response.cookies.set(olistStateCookie, "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
