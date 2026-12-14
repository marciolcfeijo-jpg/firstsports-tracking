import { beforeEach, expect, it, vi } from "vitest";
import { CarrierError } from "../integrations/carriers/types";
import { runOlistImport } from "../src/lib/olist-import-job";

const mocks = vi.hoisted(() => ({
  claim: vi.fn(),
  save: vi.fn(),
  list: vi.fn(),
  detail: vi.fn(),
  register: vi.fn(),
  access: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: { $queryRaw: mocks.claim, auditLog: { updateMany: mocks.save } },
}));
vi.mock("@/lib/olist", () => ({
  listOlistOrders: mocks.list,
  getOlistOrder: mocks.detail,
}));
vi.mock("@/lib/olist-connection", () => ({ olistAccessToken: mocks.access }));
vi.mock("@/lib/olist-import", () => ({
  registerOrLinkOlistShipment: mocks.register,
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.claim.mockResolvedValue([
    {
      recentOffset: 0,
      historicalOffset: 40,
      historicalDone: false,
      recentSince: null,
      recentStarted: null,
      lastRecent: null,
    },
  ]);
  mocks.access.mockResolvedValue("synthetic");
  mocks.register.mockResolvedValue("cadastrada");
  mocks.save.mockResolvedValue({ count: 1 });
});

it("imports changed orders and resumes the historical scan with the documented filters", async () => {
  mocks.list
    .mockResolvedValueOnce({
      itens: [{ id: 19 }, { id: 20, situacao: 2 }],
      paginacao: { total: 2 },
    })
    .mockResolvedValueOnce({ itens: [{ id: 9 }], paginacao: { total: 41 } });
  mocks.detail.mockImplementation((id: number) => ({ id }));

  await expect(runOlistImport()).resolves.toMatchObject({
    status: "processed",
    created: 2,
    skipped: 1,
    historicalDone: true,
  });
  expect(mocks.list).toHaveBeenNthCalledWith(1, 0, fetch, "synthetic", {
    orderBy: "desc",
    dataAtualizacao: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
  });
  expect(mocks.list).toHaveBeenNthCalledWith(2, 40, fetch, "synthetic", {
    orderBy: "asc",
  });
  expect(mocks.register).toHaveBeenCalledWith(
    { id: 19 },
    "OLIST_SCHEDULER",
    true,
  );
  expect(mocks.detail).not.toHaveBeenCalledWith(
    20,
    expect.anything(),
    expect.anything(),
  );
});

it("saves progress up to the order that was rate limited", async () => {
  mocks.list.mockResolvedValueOnce({
    itens: [{ id: 19 }, { id: 20 }],
    paginacao: { total: 2 },
  });
  mocks.detail
    .mockResolvedValueOnce({ id: 19 })
    .mockRejectedValueOnce(new CarrierError("RATE_LIMITED", true));

  await expect(runOlistImport()).resolves.toMatchObject({
    status: "paused",
    pause: "rate_limit",
    created: 1,
    historicalDone: false,
  });
  expect(mocks.save).toHaveBeenLastCalledWith(
    expect.objectContaining({
      data: {
        snapshot: expect.objectContaining({
          recentOffset: 1,
          historicalOffset: 40,
        }),
      },
    }),
  );
});

it("leaves the job untouched until the account is connected", async () => {
  mocks.access.mockResolvedValue(undefined);
  await expect(runOlistImport()).resolves.toEqual({ status: "not_connected" });
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(mocks.list).not.toHaveBeenCalled();
});
