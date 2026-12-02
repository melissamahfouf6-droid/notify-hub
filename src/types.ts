export const channels = ["whatsapp", "email", "webhook"] as const;
export type Channel = (typeof channels)[number];

export type EventData = Record<string, string | number | boolean>;

export type InboundEvent = {
  type: string;
  channel: Channel;
  recipient: string;
  template?: string;
  data?: EventData;
};

export type DeliveryJob = {
  deliveryId: string;
  status: string;
  attempts: number;
  type: string;
  channel: Channel;
  recipient: string;
  template: string | null;
  data: EventData;
};
