import { z } from "zod";
import { validDocument } from "../../../src/lib/validation";
import { carrierRequest } from "../http";
import { carrierDate, dateIsOnly, mapStatus, ordered } from "../normalize";
import {
  CarrierError,
  type CarrierTrackingAdapter,
  type TrackingInput,
} from "../types";

const history = z
  .array(
    z.object({
      status: z.string().trim().min(1).max(1000),
      data: z.string().trim().min(1),
      hora: z.string().trim().nullish(),
    }),
  )
  .max(2000);

export class TrackenAdapter implements CarrierTrackingAdapter {
  constructor(
    private readonly cnpj: string | null,
    private readonly fetcher: typeof fetch = fetch,
  ) {}
  validateConfiguration() {
    if (
      !process.env.TRACKEN_USERNAME?.trim() ||
      !process.env.TRACKEN_PASSWORD?.trim()
    )
      return { valid: false, reason: "CREDENTIALS_MISSING" };
    if (!this.cnpj || !/^\d{14}$/.test(this.cnpj) || !validDocument(this.cnpj))
      return { valid: false, reason: "TRACKEN_CNPJ_REQUIRED" };
    return { valid: true };
  }
  async healthCheck() {
    const { valid, reason } = this.validateConfiguration();
    return { ok: valid, reason };
  }
  normalizeEvents(payload: unknown) {
    const parsed = history.safeParse(payload);
    if (!parsed.success)
      throw new CarrierError("INVALID_TRACKEN_RESPONSE", false);
    if (!parsed.data.length) throw new CarrierError("NOT_FOUND", true);
    return ordered(
      parsed.data.map(({ status: description, data, hora }) => {
        const value = hora ? data + " " + hora : data;
        let occurredAt;
        try {
          occurredAt = carrierDate(value);
        } catch {
          throw new CarrierError("INVALID_TRACKEN_RESPONSE", false);
        }
        if (!occurredAt)
          throw new CarrierError("INVALID_TRACKEN_RESPONSE", false);
        const mapped = mapStatus(description);
        const status =
          mapped === "DELIVERED" &&
          !/^(?:entregue|pedido entregue|entrega realizada|entrega conclu[ií]da)$/i.test(
            description,
          )
            ? "UNKNOWN"
            : mapped;
        return { occurredAt, dateOnly: dateIsOnly(value), description, status };
      }),
    );
  }
  async trackShipment({ invoiceNumber }: TrackingInput) {
    const config = this.validateConfiguration();
    if (!config.valid || !this.cnpj)
      throw new CarrierError(config.reason!, false);
    if (!/^\d+$/.test(invoiceNumber))
      throw new CarrierError("INVALID_INVOICE", false);
    const auth = Buffer.from(
      process.env.TRACKEN_USERNAME + ":" + process.env.TRACKEN_PASSWORD,
    ).toString("base64");
    const payload = await carrierRequest(
      "https://tracken.app.br/tracken/api/pedido/historico?notafiscal=" +
        invoiceNumber,
      {
        method: "GET",
        headers: {
          Authorization: "Basic " + auth,
          cpfcnpjtransportadora: this.cnpj,
          Accept: "application/json",
        },
      },
      this.fetcher,
    );
    const events = this.normalizeEvents(payload);
    const last = events[events.length - 1];
    return {
      carrier: "TM",
      events,
      currentStatus: last.status,
      deliveredAt: last.status === "DELIVERED" ? last.occurredAt : undefined,
    };
  }
}
