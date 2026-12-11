import { type NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { connectOlist } from "@/lib/olist-connection";
import { olistOrdersPage, olistStateCookie } from "@/lib/olist-oauth";
import { noStore, secretMatches } from "@/lib/security";

export async function GET(request: NextRequest) {
  const result = new URL(olistOrdersPage, request.url);
  result.searchParams.set("conexao", "autorizacao-falhou");
  try {
    const admin = await requireAdmin(["ADMIN"]);
    const { searchParams } = request.nextUrl;
    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const expected = request.cookies.get(olistStateCookie)?.value;
    // Bind the OAuth callback to the same browser and portal administrator.
    if (
      code &&
      code.length <= 2048 &&
      state &&
      expected &&
      secretMatches(state + "." + admin.id, expected)
    ) {
      await connectOlist(code);
      result.searchParams.set("conexao", "ok");
    }
  } catch {
    // Neither a provider error nor the returned code belongs in the redirect.
  }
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
