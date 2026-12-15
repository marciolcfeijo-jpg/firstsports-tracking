import { type NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { connectOlist } from "@/lib/olist-connection";
import { olistEnviosStateCookie, olistOrdersPage } from "@/lib/olist-oauth";
import { noStore, secretMatches } from "@/lib/security";

export async function GET(request: NextRequest) {
  const result = new URL(olistOrdersPage, request.url);
  result.searchParams.set("envios", "falhou");
  try {
    const admin = await requireAdmin(["ADMIN"]);
    const { searchParams } = request.nextUrl;
    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const [expected, adminId, verifier] = (
      request.cookies.get(olistEnviosStateCookie)?.value ?? ""
    ).split(".");
    if (
      code &&
      code.length <= 2048 &&
      state &&
      expected &&
      adminId === admin.id &&
      verifier &&
      /^[A-Za-z0-9_-]{64}$/.test(verifier) &&
      secretMatches(state, expected)
    ) {
      await connectOlist(code, verifier);
      result.searchParams.set("envios", "ok");
    }
  } catch {
    // Credentials and provider responses stay server-side.
  }
  const response = NextResponse.redirect(result, {
    status: 303,
    headers: noStore,
  });
  response.cookies.set(olistEnviosStateCookie, "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
