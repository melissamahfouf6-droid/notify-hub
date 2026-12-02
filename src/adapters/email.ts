import nodemailer from "nodemailer";
import type { EventData } from "../types.js";
import type { ChannelAdapter, OutboundMessage } from "./types.js";

const templates: Record<string, { subject: string; text: string }> = {
  order_confirmed: {
    subject: "Order {{orderId}} is confirmed",
    text: "Hello {{name}}, order {{orderId}} is confirmed.",
  },
  shipment_update: {
    subject: "Shipment {{shipmentId}} is {{status}}",
    text: "Hello {{name}}, shipment {{shipmentId}} is now {{status}}.",
  },
};

export function renderTemplate(name: string | null, data: EventData, eventType: string): { subject: string; text: string } {
  const source = (name && templates[name]) || {
    subject: eventType,
    text: Object.entries(data)
      .map(([key, value]) => `${key}: ${String(value)}`)
      .join("\n") || eventType,
  };
  const fill = (value: string) => value.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => String(data[key] ?? ""));
  return { subject: fill(source.subject), text: fill(source.text) };
}

export function createEmailAdapter(options: { host: string; port: number; from: string }): ChannelAdapter {
  const transport = options.host
    ? nodemailer.createTransport({ host: options.host, port: options.port, secure: false })
    : nodemailer.createTransport({ jsonTransport: true });

  return {
    channel: "email",
    async deliver(message: OutboundMessage) {
      const rendered = renderTemplate(message.template, message.data, message.type);
      try {
        const info = await transport.sendMail({
          from: options.from,
          to: message.recipient,
          subject: rendered.subject,
          text: rendered.text,
        });
        return { ok: true, providerId: info.messageId || `email.${message.deliveryId}` };
      } catch (error) {
        const status = typeof error === "object" && error && "responseCode" in error ? Number(error.responseCode) : 0;
        return {
          ok: false,
          retryable: status === 0 || status >= 500,
          status: Number.isFinite(status) ? status : 0,
          error: error instanceof Error ? error.message : "smtp send failed",
        };
      }
    },
  };
}
