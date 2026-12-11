import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import {
  olistAuthorizationUrl,
  olistOrdersPage,
  olistStateCookie,
} from "@/lib/olist-oauth";
import { checkOrigin, noStore, rateLimit } from "@/lib/security";

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const admin = await requireAdmin(["ADMIN"]);
    await rateLimit("olist:connect:" + admin.id, 10, 60);
    const state = randomBytes(32).toString("base64url");
    const url = olistAuthorizationUrl(state);
    const response = NextResponse.redirect(url, {
      status: 303,
      headers: noStore,
    });
    response.cookies.set(olistStateCookie, state + "." + admin.id, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 600,
    });
    return response;
  } catch {
    const result = new URL(olistOrdersPage, request.url);
    result.searchParams.set("conexao", "inicio-falhou");
    return NextResponse.redirect(result, { status: 303, headers: noStore });
  }
}
