import { afterEach, expect, it, vi } from "vitest";
const claim = vi.hoisted(() => vi.fn().mockResolvedValue({ count: 1 }));
vi.mock("../src/lib/db", () => ({ db: { rateLimit: { createMany: claim } } }));
vi.mock("@prisma/client", () => ({
  Prisma: { PrismaClientKnownRequestError: class extends Error {} },
}));
vi.mock("../src/lib/sync", () => ({
  scheduledTrackingBatches: 10,
  syncDue: vi.fn().mockResolvedValue({ processed: 0, results: [] }),
}));
vi.mock("../src/lib/olist-connection", () => ({
  olistAccessToken: vi.fn(),
}));
import { olistAccessToken } from "../src/lib/olist-connection";
import { syncDue } from "../src/lib/sync";
import { GET as scheduled } from "../src/app/api/internal/sync/[carrier]/route";
import config from "../vercel.json";
const GET = (r: Request, carrier = "OLIST") =>
  scheduled(r, { params: Promise.resolve({ carrier }) });
import { POST } from "../src/app/api/internal/sync/route";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it("refuses scheduler calls without configuration or authentication", async () => {
  vi.stubEnv("CRON_SECRET", "");
  expect(
    (await GET(new Request("https://example.test/api/internal/sync"))).status,
  ).toBe(503);
  vi.stubEnv("CRON_SECRET", "isolated-scheduler-secret-at-least-32-characters");
  expect(
    (await GET(new Request("https://example.test/api/internal/sync"))).status,
  ).toBe(401);
  expect(syncDue).not.toHaveBeenCalled();
});
it.each([GET, POST])(
  "runs the existing worker for authenticated scheduler calls",
  async (handler) => {
    const secret = "isolated-scheduler-secret-at-least-32-characters";
    vi.stubEnv("CRON_SECRET", secret);
    const response = await handler(
      new Request("https://example.test/api/internal/sync", {
        headers: { authorization: `Bearer ${secret}` },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ processed: 0, results: [] });
    expect(syncDue).toHaveBeenCalledOnce();
    if (handler === GET) expect(olistAccessToken).toHaveBeenCalledWith(true);
    else expect(olistAccessToken).not.toHaveBeenCalled();
  },
);

it("separa as filas por hora, com Olist por último", async () => {
  const jobs = config.crons.filter((c) =>
    c.path.startsWith("/api/internal/sync"),
  );
  expect(jobs.map((j) => j.path.split("/").pop())).toEqual([
    "ALFA",
    "BRASPRESS",
    "ICARO",
    "TM",
    "CORREIOS",
    "OLIST",
  ]);
  const secret = "x".repeat(32);
  vi.stubEnv("CRON_SECRET", secret);
  for (const [index, job] of jobs.entries()) {
    expect(job.schedule).toBe("0 " + (9 + index) + " * * *");
    const carrier = job.path.split("/").pop()!;
    const r = new Request("https://example.test" + job.path, {
      headers: { authorization: "Bearer " + secret },
    });
    expect((await GET(r, carrier)).status).toBe(200);
    expect(syncDue).toHaveBeenLastCalledWith(undefined, {
      carrier,
      maxBatches: 10,
    });
  }
  expect(olistAccessToken).toHaveBeenCalledOnce();
});
it("ignora duplicidade diária e rejeita fila desconhecida", async () => {
  const secret = "x".repeat(32);
  vi.stubEnv("CRON_SECRET", secret);
  const r = new Request("https://example.test", {
    headers: { authorization: "Bearer " + secret },
  });
  expect((await GET(r, "OUTRA")).status).toBe(400);
  claim.mockResolvedValueOnce({ count: 0 });
  expect(await (await GET(r, "ALFA")).json()).toMatchObject({
    duplicate: true,
  });
  expect(syncDue).not.toHaveBeenCalled();
});
