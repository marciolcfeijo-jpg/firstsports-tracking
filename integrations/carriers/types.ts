import type {
  defaultTrackingRequest,
  trackingRequest,
} from "./correios/diagnostic";
import { z } from "zod";
export const statusSchema = z.enum([
  "INVOICED",
  "AWAITING_PICKUP",
  "PICKED_UP",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "EXCEPTION",
  "RETURNING",
  "RETURNED",
  "CANCELLED",
  "UNKNOWN",
]);
export type ShipmentStatus = z.infer<typeof statusSchema>;
export const eventSchema = z.object({
  externalCode: z.string().optional(),
  occurredAt: z.iso.datetime({ offset: true }),
  dateOnly: z.boolean().optional(),
  description: z.string().min(1).max(1000),
  location: z.string().max(160).optional(),
  status: statusSchema,
});
export const resultSchema = z
  .object({
    carrier: z.string(),
    trackingNumber: z.string().optional(),
    currentStatus: statusSchema,
    estimatedDelivery: z.iso.datetime({ offset: true }).optional(),
    deliveredAt: z.iso.datetime({ offset: true }).optional(),
    proofOfDeliveryUrl: z.url().optional(),
    events: z.array(eventSchema).max(2000),
    diagnostics: z
      .object({
        timelineReceived: z.number().int().nonnegative(),
        occurrencesReceived: z.number().int().nonnegative(),
        undatedReceived: z.number().int().nonnegative(),
        eventsNormalized: z.number().int().nonnegative(),
        historySource: z
          .enum(["conhecimento", "raiz", "ambos", "ausente"])
          .optional(),
        structure: z
          .object({
            rootFields: z.array(z.string()).max(40),
            knowledgeFields: z.array(z.string()).max(40),
            arrayFields: z.array(z.string().max(512)).max(20),
          })
          .optional(),
      })
      .optional(),
  })
  .refine(
    (r) => r.currentStatus !== "DELIVERED" || !!r.deliveredAt,
    "Entrega sem data de confirmação",
  );
export type TrackingEvent = z.infer<typeof eventSchema>;
export type TrackingResult = z.infer<typeof resultSchema>;
export interface TrackingInput {
  trackingCode?: string;
  invoiceAccessKey?: string;
  orderNumber?: string;
  issuedAt?: string;
  invoiceNumber: string;
  invoiceSeries: string;
  senderDocument: string;
  payerDocument?: string;
}
export interface CarrierTrackingAdapter {
  trackShipment(input: TrackingInput): Promise<TrackingResult>;
  validateConfiguration(): { valid: boolean; reason?: string };
  normalizeEvents(payload: unknown): TrackingEvent[];
  healthCheck(): Promise<{ ok: boolean; reason?: string }>;
}
export const correiosErrorCodePattern = /^SRO-\d{3}$/;
export type CorreiosRequestContext = {
  carrier: "CORREIOS";
  operation: "token" | "contractToken" | "tracking";
  acceptLanguage?: "*" | "pt-BR";
  environment: "production" | "homologacao";
};
export const icaroAmbiguitySchema = z.object({
  carrier: z.literal("ICARO"),
  freightCount: z.number().int().min(2).max(2000),
  freights: z
    .array(
      z.object({
        id: z
          .string()
          .regex(/^\d{1,40}$/)
          .optional(),
        cte: z
          .string()
          .regex(/^\d{1,44}$/)
          .optional(),
        forecast: z.iso.datetime({ offset: true }).nullable(),
        lastOccurrenceAt: z.iso.datetime({ offset: true }),
        status: statusSchema,
        statusAt: z.iso.datetime({ offset: true }),
      }),
    )
    .max(10),
});
export type CarrierResponseDiagnostics =
  | (CorreiosRequestContext & {
      httpStatus: number;
      providerCode?: string;
      request?: typeof trackingRequest | typeof defaultTrackingRequest;
      messageExcerpt?: string;
    })
  | z.infer<typeof icaroAmbiguitySchema>
  | {
      carrier: "ALFA";
      format: "json" | "xml";
      issues: {
        field: string;
        code: string;
        receivedType: string;
        stringKind?: "empty" | "nonempty";
      }[];
    };
export class CarrierError extends Error {
  constructor(
    public code: string,
    public retryable: boolean,
    public responseDiagnostics?: CarrierResponseDiagnostics,
  ) {
    super(code);
  }
}

export const alfaDiagnosticFieldNames = [
  "wsRastreamento",
  "rst",
  "rstStatus",
  "@_stsCd",
  "NF",
  "@_nro",
  "NFCtrc",
  "NFDataPrevista",
  "embarque",
  "embNF",
  "entrega",
  "entS",
  "entNF",
  "status",
  "dadosCte",
  "numeroNota",
  "numeroCte",
  "dataPrivista",
  "dataPrevista",
  "dadosEmbarque",
  "cidadeOrigem",
  "cidadeDestino",
  "horaSaida",
  "horaChegada",
  "dadosEntrega",
  "dataEntrega",
  "urlComprovante",
  "ocorrenciasExtras",
  "codigoOcorrencia",
  "dataOcorrencia",
  "descricaoOcorrencia",
];
