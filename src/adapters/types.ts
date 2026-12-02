import type { Channel, EventData } from "../types.js";

export type OutboundMessage = {
  deliveryId: string;
  type: string;
  channel: Channel;
  recipient: string;
  template: string | null;
  data: EventData;
};

export type DeliveryResult =
  | { ok: true; providerId: string }
  | { ok: false; retryable: boolean; status: number; error: string };

export interface ChannelAdapter {
  readonly channel: Channel;
  deliver(message: OutboundMessage): Promise<DeliveryResult>;
}

const RETRYABLE = new Set([429, 502, 503, 504]);

export function resultFromStatus(status: number, error: string): DeliveryResult {
  if (status >= 200 && status < 300) {
    return { ok: true, providerId: "" };
  }
  return {
    ok: false,
    retryable: RETRYABLE.has(status) || status >= 500 || status === 0,
    status,
    error,
  };
}
