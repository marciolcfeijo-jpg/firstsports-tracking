import { afterEach, expect, it, vi } from "vitest";
import { CorreiosAdapter } from "../integrations/carriers/correios";
const code = "AA123456789BR";
const input = {
  trackingCode: code,
  invoiceNumber: "123",
  invoiceSeries: "1",
  senderDocument: "11222333000181",
};
// Synthetic response using the field names in the supplied official manual.
const payload = {
  objetos: [
    {
      codObjeto: code,
      dtPrevista: "2026-10-28T18:00:00",
      eventos: [
        {
          codigo: "BDE",
          tipo: "01",
          dtHrCriado: "2026-10-27T10:00:00",
          descricao: "Objeto entregue ao destinatário",
          unidade: { endereco: { cidade: "Cidade teste", uf: "SP" } },
        },
        {
          codigo: "OEC",
          tipo: "03",
          dtHrCriado: "2026-10-27T08:00:00",
          descricao: "Objeto em rota de entrega",
        },
        {
          codigo: "RO",
          tipo: "01",
          dtHrCriado: "2026-10-26T12:00:00",
          descricao: "Objeto em trânsito",
          unidadeDestino: { endereco: { cidade: "Destino teste", uf: "SP" } },
        },
        {
          codigo: "PO",
          tipo: "01",
          dtHrCriado: "2026-10-25T12:00:00",
          descricao: "Objeto postado",
        },
      ],
    },
  ],
};
const json = (data: unknown) =>
  new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json" },
  });
function configure() {
  vi.stubEnv("CORREIOS_USERNAME", "synthetic-user");
  vi.stubEnv("CORREIOS_ACCESS_CODE", "synthetic-access-code");
  vi.stubEnv("CORREIOS_POSTING_CARD", "synthetic-card");
  vi.stubEnv("CORREIOS_ENVIRONMENT", "production");
}
afterEach(() => vi.unstubAllEnvs());
it("authenticates server-side and requests every event for the registered object", async () => {
  configure();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(json({ token: "synthetic-token" }))
    .mockResolvedValueOnce(json(payload));
  const result = await new CorreiosAdapter(fetcher).trackShipment(input);
  expect(fetcher.mock.calls[0][0]).toBe(
    "https://api.correios.com.br/token/v1/autentica/cartaopostagem",
  );
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
    numero: "synthetic-card",
  });
  expect(fetcher.mock.calls[1][0]).toBe(
    `https://api.correios.com.br/srorastro/v1/objetos/${code}?resultado=T`,
  );
  expect(fetcher.mock.calls[1][1].headers.Authorization).toBe(
    "Bearer synthetic-token",
  );
  expect(fetcher.mock.calls[1][1].headers["Accept-Language"]).toBe("pt-BR");
  expect(result.events).toHaveLength(4);
  expect(result.events.map((e) => e.status)).toEqual([
    "PICKED_UP",
    "IN_TRANSIT",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
  ]);
  expect(result.events[1].description).toContain("Destino teste / SP");
  expect(result.deliveredAt).toBe("2026-10-27T13:00:00.000Z");
  expect(result.events.at(-1)?.location).toBe("Cidade teste / SP");
  expect(JSON.stringify(result)).not.toContain("synthetic-token");
});
it("does not call the provider without credentials or a valid object code", async () => {
  vi.stubEnv("CORREIOS_USERNAME", "");
  const fetcher = vi.fn();
  await expect(
    new CorreiosAdapter(fetcher).trackShipment(input),
  ).rejects.toThrow("CREDENTIALS_MISSING");
  configure();
  await expect(
    new CorreiosAdapter(fetcher).trackShipment({
      ...input,
      trackingCode: undefined,
    }),
  ).rejects.toThrow("TRACKING_CODE_REQUIRED");
  await expect(
    new CorreiosAdapter(fetcher).trackShipment({
      ...input,
      trackingCode: "https://evil.test",
    }),
  ).rejects.toThrow("TRACKING_CODE_REQUIRED");
  expect(fetcher).not.toHaveBeenCalled();
});
it("uses the fixed homologation host when explicitly selected", async () => {
  configure();
  vi.stubEnv("CORREIOS_ENVIRONMENT", "homologacao");
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(json({ token: "fixture" }))
    .mockResolvedValueOnce(json(payload));
  await new CorreiosAdapter(fetcher).trackShipment(input);
  expect(fetcher.mock.calls[0][0]).toContain("https://apihom.correios.com.br/");
  vi.stubEnv("CORREIOS_ENVIRONMENT", "https://evil.test");
  expect(new CorreiosAdapter(fetcher).validateConfiguration().valid).toBe(
    false,
  );
});
it("rejects unexpected objects and does not invent events for missing history", async () => {
  configure();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(json({ token: "fixture" }))
    .mockResolvedValueOnce(
      json({ objetos: [{ codObjeto: "ZZ987654321BR", eventos: [] }] }),
    );
  await expect(
    new CorreiosAdapter(fetcher).trackShipment(input),
  ).rejects.toThrow("NOT_FOUND");
  const empty = vi
    .fn()
    .mockResolvedValueOnce(json({ token: "fixture" }))
    .mockResolvedValueOnce(
      json({ objetos: [{ codObjeto: code, eventos: [] }] }),
    );
  await expect(new CorreiosAdapter(empty).trackShipment(input)).rejects.toThrow(
    "TRACKING_UNAVAILABLE",
  );
});
it("does not confuse failed delivery attempts with confirmed delivery", () => {
  const raw = {
    objetos: [
      {
        codObjeto: code,
        eventos: [
          {
            codigo: "BDE",
            tipo: "02",
            dtHrCriado: "2026-10-27T10:00:00",
            descricao: "Objeto não entregue - destinatário ausente",
          },
        ],
      },
    ],
  };
  expect(new CorreiosAdapter().normalizeEvents(raw)[0].status).toBe(
    "EXCEPTION",
  );
});

it.each([
  ["token", 400],
  ["token", 401],
  ["tracking", 403],
  ["tracking", 503],
] as const)(
  "reports only safe HTTP context for %s failures (%i)",
  async (operation, status) => {
    configure();
    const fetcher = vi.fn<typeof fetch>();
    if (operation === "tracking")
      fetcher.mockResolvedValueOnce(json({ token: "PRIVATE_TOKEN" }));
    fetcher.mockResolvedValueOnce(
      new Response("PRIVATE_REMOTE_ERROR", { status }),
    );
    try {
      await new CorreiosAdapter(fetcher).trackShipment(input);
      expect.fail("Expected carrier error");
    } catch (error) {
      expect(error).toMatchObject({
        code:
          status === 401 || status === 403
            ? "AUTH_FAILED"
            : "UPSTREAM_HTTP_ERROR",
        responseDiagnostics: {
          carrier: "CORREIOS",
          operation,
          environment: "production",
          httpStatus: status,
        },
      });
      expect(JSON.stringify(error)).not.toContain("PRIVATE");
      if (operation === "token") expect(fetcher).toHaveBeenCalledTimes(1);
    }
  },
);

it.each([
  { msgs: ["SRO-019: PRIVATE_REMOTE_ERROR"], expected: "SRO-019" },
  { msgs: ["PRIVATE_REMOTE_ERROR"], expected: undefined },
  { msgs: ["SRO-019: PRIVATE", "SRO-020: PRIVATE"], expected: undefined },
  { msgs: ["SRO-019: " + "PRIVATE".repeat(3000)], expected: undefined },
])(
  "preserves only an unambiguous SRO code on HTTP 400",
  async ({ msgs, expected }) => {
    configure();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ token: "PRIVATE_TOKEN" }))
      .mockResolvedValueOnce(Response.json({ msgs }, { status: 400 }));
    const error = await new CorreiosAdapter(fetcher)
      .trackShipment(input)
      .catch((error: unknown) => error);
    expect(error).toMatchObject({
      code: "UPSTREAM_HTTP_ERROR",
      retryable: false,
      responseDiagnostics: {
        carrier: "CORREIOS",
        operation: "tracking",
        environment: "production",
        httpStatus: 400,
      },
    });
    if (expected)
      expect(error).toHaveProperty(
        "responseDiagnostics.providerCode",
        expected,
      );
    else expect(error).not.toHaveProperty("responseDiagnostics.providerCode");
    expect(JSON.stringify(error)).not.toContain("PRIVATE");
  },
);

it.each([400, 422])(
  "filters SRO explanations and reports the request template on HTTP %i",
  async (status) => {
    configure();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ token: "PRIVATE_TOKEN" }))
      .mockResolvedValueOnce(
        Response.json(
          {
            msgs: [
              "SRO-018: Objeto AA123456789BR não vinculado ao cartão 1234567890. PRIVATE_TOKEN cliente@example.test https://example.test/objeto 111.222.333-44",
            ],
          },
          { status },
        ),
      );
    const error = await new CorreiosAdapter(fetcher)
      .trackShipment(input)
      .catch((error: unknown) => error);
    expect(error).toMatchObject({
      responseDiagnostics: {
        operation: "tracking",
        providerCode: "SRO-018",
        httpStatus: status,
        request: "GET /srorastro/v1/objetos/{codigoObjeto}?resultado=T",
        messageExcerpt: "objeto … não vinculado ao cartão …",
      },
    });
    expect(JSON.stringify(error)).not.toMatch(
      /PRIVATE|123456|example|111\.222/,
    );
  },
);

it("uses the contract associated with the card only for the isolated probe", async () => {
  configure();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      json({
        token: "card-token",
        cartaoPostagem: { contrato: "0012345678", dr: 10 },
      }),
    )
    .mockResolvedValueOnce(json({ token: "contract-token" }))
    .mockResolvedValueOnce(json(payload));
  const result = await new CorreiosAdapter(fetcher).testContract(code);
  expect(result).toEqual({ events: 4 });
  expect(fetcher.mock.calls[1][0]).toBe(
    "https://api.correios.com.br/token/v1/autentica/contrato",
  );
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({
    numero: "0012345678",
    dr: 10,
  });
  expect(
    new Headers(fetcher.mock.calls[2][1]?.headers).get("Authorization"),
  ).toBe("Bearer contract-token");
  expect(fetcher.mock.calls[2][0]).toBe(
    "https://api.correios.com.br/srorastro/v1/objetos/" + code + "?resultado=T",
  );
});

it("stops before contract authentication without card metadata", async () => {
  configure();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json({ token: "card-token" }));
  await expect(
    new CorreiosAdapter(fetcher).testContract(code),
  ).rejects.toMatchObject({ code: "CORREIOS_CONTRACT_METADATA_MISSING" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("distinguishes a rejected contract token without falling back to card tracking", async () => {
  configure();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      json({
        token: "card-token",
        cartaoPostagem: { contrato: "0012345678", dr: 10 },
      }),
    )
    .mockResolvedValueOnce(new Response("private", { status: 403 }));
  await expect(
    new CorreiosAdapter(fetcher).testContract(code),
  ).rejects.toMatchObject({
    responseDiagnostics: { operation: "contractToken", httpStatus: 403 },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  "compares only Accept-Language after SRO-018 (success %s)",
  async (success) => {
    configure();
    const rejected = () =>
      Response.json(
        {
          msgs: [
            "SRO-018: Permitido apenas os valores pt-BR e en-US para Accept-Language PRIVATE",
          ],
        },
        { status: 400 },
      );
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          token: "PRIVATE_CARD",
          cartaoPostagem: { contrato: "0012345678", dr: 10 },
        }),
      )
      .mockResolvedValueOnce(json({ token: "PRIVATE_TOKEN" }))
      .mockResolvedValueOnce(rejected())
      .mockResolvedValueOnce(success ? json(payload) : rejected());
    const result = await new CorreiosAdapter(fetcher).testContract(code);
    expect(fetcher).toHaveBeenCalledTimes(4);
    const [first, second] = fetcher.mock.calls.slice(2);
    expect(first[0]).toBe(second[0]);
    expect(second[0]).toBe(
      "https://api.correios.com.br/srorastro/v1/objetos/" +
        code +
        "?resultado=T",
    );
    expect(first[1]?.headers).toMatchObject({ "Accept-Language": "*" });
    expect(second[1]?.headers).toEqual({
      ...first[1]?.headers,
      "Accept-Language": "pt-BR",
    });
    expect(result).toMatchObject({
      comparison: {
        wildcard: {
          acceptLanguage: "*",
          providerCode: "SRO-018",
          messageExcerpt:
            "permitido apenas os valores pt br e en us para accept language …",
        },
        ptBR: success
          ? { events: 4 }
          : {
              providerCode: "SRO-018",
              acceptLanguage: "pt-BR",
              request: "GET /srorastro/v1/objetos/{codigoObjeto}?resultado=T",
            },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE|AA123456789BR|0012345678/,
    );
  },
);

it("does not retry SRO-018 during ordinary tracking", async () => {
  configure();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json({ token: "test" }))
    .mockResolvedValueOnce(
      Response.json({ msgs: ["SRO-018: falha"] }, { status: 400 }),
    );
  await expect(
    new CorreiosAdapter(fetcher).trackShipment(input),
  ).rejects.toMatchObject({ code: "UPSTREAM_HTTP_ERROR" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
