import { z } from "zod";
import { carrierRequest } from "../http";
import { mapStatus } from "../normalize";
import {
  CarrierError,
  type CarrierTrackingAdapter,
  type ShipmentStatus,
  type TrackingInput,
  type TrackingResult,
} from "../types";

const statuses: Record<string, ShipmentStatus> = {
  ready_to_ship: "AWAITING_PICKUP",
  collected: "PICKED_UP",
  received: "IN_TRANSIT",
  shipped: "IN_TRANSIT",
  awaiting_pickup_by_receiver: "EXCEPTION",
  seized_for_inspection: "EXCEPTION",
  delivered: "DELIVERED",
  returning_to_hub: "RETURNING",
  returned_to_hub: "RETURNING",
  returning_to_sender: "RETURNING",
  returned_to_sender: "RETURNED",
  returned: "RETURNED",
  canceled: "CANCELLED",
  lost: "EXCEPTION",
  stolen: "EXCEPTION",
};

const dateTime = z.iso.datetime({ offset: true });
const eventSchema = z.object({
  id: z.string().min(1).max(150),
  hash: z.string().min(1).max(150),
  tracking_code: z.string().nullish(),
  datetime: z.string().nullish(),
  carrier_status: z.string().min(1),
  status: z.string().nullish(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  occurrence: z.boolean().optional(),
  carrier_promissed_date: z.string().nullish(),
});
const payloadSchema = z.array(eventSchema).max(2000);

export class OlistEnviosAdapter implements CarrierTrackingAdapter {
  constructor(
    private readonly accessToken: () => Promise<string | undefined>,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  validateConfiguration() {
    return process.env.OLIST_ENVIOS_CLIENT_ID &&
      process.env.OLIST_ENVIOS_CLIENT_SECRET
      ? { valid: true }
      : { valid: false, reason: "OLIST_ENVIOS_CONFIG_MISSING" };
  }

  async healthCheck() {
    const config = this.validateConfiguration();
    return { ok: config.valid, reason: config.reason };
  }

  private parseEvents(raw: unknown, trackingCode?: string) {
    const parsed = payloadSchema.safeParse(raw);
    if (!parsed.success)
      throw new CarrierError("INVALID_OLIST_ENVIOS_RESPONSE", false);
    const events = parsed.data.flatMap((event) => {
      if (
        trackingCode &&
        event.tracking_code &&
        event.tracking_code !== trackingCode
      )
        throw new CarrierError("INVALID_OLIST_ENVIOS_RESPONSE", false);
      if (!dateTime.safeParse(event.datetime).success) return [];
      const description = (
        event.description?.trim() ||
        event.title?.trim() ||
        event.carrier_status
      ).slice(0, 1000);
      const status =
        event.status && Object.hasOwn(statuses, event.status)
          ? statuses[event.status]
          : undefined;
      const textualStatus = mapStatus(description);
      const resolved =
        status === "IN_TRANSIT" && textualStatus === "OUT_FOR_DELIVERY"
          ? textualStatus
          : (status ?? (event.occurrence ? "EXCEPTION" : textualStatus));
      return [
        {
          externalCode: "olist-envios:" + event.hash,
          occurredAt: new Date(event.datetime!).toISOString(),
          description,
          status: resolved,
          promised: event.carrier_promissed_date,
        },
      ];
    });
    return [
      ...new Map(events.map((event) => [event.externalCode, event])).values(),
    ].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  }

  normalizeEvents(raw: unknown) {
    return this.parseEvents(raw).map(
      ({ externalCode, occurredAt, description, status }) => ({
        externalCode,
        occurredAt,
        description,
        status,
      }),
    );
  }

  async trackShipment(input: TrackingInput): Promise<TrackingResult> {
    const code = input.trackingCode?.trim();
    if (!code || !/^[A-Za-z0-9_-]{1,120}$/.test(code))
      throw new CarrierError("TRACKING_CODE_REQUIRED", false);
    const token = await this.accessToken();
    if (!token) throw new CarrierError("OLIST_ENVIOS_NOT_CONNECTED", false);
    const raw = await carrierRequest(
      "https://envios-api.olist.com/v1/trackings/" + encodeURIComponent(code),
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: "Bearer " + token,
        },
      },
      this.fetcher,
    );
    const history = this.parseEvents(raw, code);
    const latest =
      history.findLast(({ status }) => status !== "UNKNOWN") ?? history.at(-1);
    if (!latest)
      throw new CarrierError("OLIST_ENVIOS_HISTORY_UNAVAILABLE", true);
    const promised = history.findLast(
      ({ promised }) => z.iso.date().safeParse(promised).success,
    )?.promised;
    return {
      carrier: "OLIST",
      trackingNumber: code,
      currentStatus: latest.status,
      estimatedDelivery: promised ? promised + "T15:00:00.000Z" : undefined,
      deliveredAt:
        latest.status === "DELIVERED" ? latest.occurredAt : undefined,
      events: history.map(
        ({ externalCode, occurredAt, description, status }) => ({
          externalCode,
          occurredAt,
          description,
          status,
        }),
      ),
    };
  }
}
