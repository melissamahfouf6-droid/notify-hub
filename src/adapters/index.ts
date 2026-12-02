import type { Config } from "../config.js";
import type { Channel } from "../types.js";
import { createEmailAdapter } from "./email.js";
import type { ChannelAdapter } from "./types.js";
import { createWebhookAdapter } from "./webhook.js";
import { createWhatsAppAdapter } from "./whatsapp.js";

export function createAdapters(config: Config): Record<Channel, ChannelAdapter> {
  return {
    whatsapp: createWhatsAppAdapter({
      mode: config.whatsappMode,
      apiUrl: config.whatsappApiUrl,
      token: config.whatsappToken,
    }),
    email: createEmailAdapter({
      host: config.smtpHost,
      port: config.smtpPort,
      from: config.smtpFrom,
    }),
    webhook: createWebhookAdapter({ signingSecret: config.webhookSecret }),
  };
}

export type { ChannelAdapter, DeliveryResult, OutboundMessage } from "./types.js";
