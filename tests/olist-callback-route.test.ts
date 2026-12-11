import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { GET } from "../src/app/api/admin/olist/callback/route";

const mocks = vi.hoisted(() => ({
  exchange: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(async () => ({ id: "synthetic-admin" })),
}));
vi.mock("@/lib/olist-connection", () => ({
  saveOlistConnection: mocks.save,
}));
vi.mock("@/lib/olist-oauth", () => ({
  exchangeOlistToken: mocks.exchange,
  olistOrdersPage: "/admin/pedidos/olist",
  olistStateCookie: "__Host-olist-state",
}));
vi.mock("@/lib/security", () => ({
  noStore: { "Cache-Control": "no-store, private" },
  secretMatches: (actual: string, expected: string) => actual === expected,
}));

beforeEach(() => {
  mocks.exchange
    .mockReset()
    .mockResolvedValue({ access_token: "private-token" });
  mocks.save.mockReset().mockResolvedValue(undefined);
});

function callback(query: string, cookie = "test-state.synthetic-admin") {
  return GET(
    new NextRequest(
      "https://tracking.example.test/api/admin/olist/callback?" + query,
      { headers: { cookie: "__Host-olist-state=" + cookie } },
    ),
  );
}

it.each([
  ["exchange", "troca-token-falhou"],
  ["save", "salvar-conexao-falhou"],
] as const)(
  "reports %s failure without credentials in the redirect",
  async (step, result) => {
    mocks[step].mockRejectedValue(new Error("private-message"));
    const response = await callback("state=test-state&code=private-code");
    expect(response.headers.get("location")).toBe(
      "https://tracking.example.test/admin/pedidos/olist?conexao=" + result,
    );
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  },
);

it("rejects an unbound OAuth response before exchanging the code", async () => {
  const response = await callback(
    "state=test-state&code=private-code",
    "test-state.other-admin",
  );
  expect(response.headers.get("location")).toContain("conexao=estado-invalido");
  expect(mocks.exchange).not.toHaveBeenCalled();
});

it("confirms the connection only after storing the credentials", async () => {
  const response = await callback("state=test-state&code=private-code");
  expect(mocks.save).toHaveBeenCalledWith({ access_token: "private-token" });
  expect(response.headers.get("location")).toContain("conexao=ok");
});
