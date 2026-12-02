import { resultFromStatus, type ChannelAdapter, type OutboundMessage } from "./types.js";

export type WhatsAppPayload = {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  to: string;
  type: "template";
  template: {
    name: string;
    language: { code: string };
    components: Array<{ type: "body"; parameters: Array<{ type: "text"; text: string }> }>;
  };
};

export function formatWhatsAppPayload(message: OutboundMessage): WhatsAppPayload {
  const parameters = Object.entries(message.data).map(([, value]) => ({
    type: "text" as const,
    text: String(value),
  }));
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: message.recipient.replace(/^\+/, ""),
    type: "template",
    template: {
      name: message.template ?? "notification",
      language: { code: "en" },
      components: parameters.length > 0 ? [{ type: "body", parameters }] : [],
    },
  };
}

export function createWhatsAppAdapter(options: {
  mode: "sandbox" | "live";
  apiUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}): ChannelAdapter {
  return {
    channel: "whatsapp",
    async deliver(message) {
      const payload = formatWhatsAppPayload(message);
      if (options.mode === "sandbox") {
        return { ok: true, providerId: `wamid.sandbox.${message.deliveryId}` };
      }
      if (!options.apiUrl) {
        return { ok: false, retryable: false, status: 500, error: "whatsapp api url is not configured" };
      }
      try {
        const response = await (options.fetchImpl ?? fetch)(options.apiUrl, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) {
          const body = (await response.json().catch(() => ({}))) as { messages?: Array<{ id?: string }> };
          return { ok: true, providerId: body.messages?.[0]?.id ?? `wamid.live.${message.deliveryId}` };
        }
        const text = await response.text();
        return resultFromStatus(response.status, text.slice(0, 300) || response.statusText);
      } catch (error) {
        return {
          ok: false,
          retryable: true,
          status: 0,
          error: error instanceof Error ? error.message : "whatsapp request failed",
        };
      }
    },
  };
}
