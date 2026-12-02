import { signBody } from "../signature.js";
import { resultFromStatus, type ChannelAdapter, type OutboundMessage } from "./types.js";

function blockedTarget(recipient: string): boolean {
  try {
    const url = new URL(recipient);
    const host = url.hostname.toLowerCase();
    return host === "169.254.169.254" || host === "metadata.google.internal";
  } catch {
    return true;
  }
}

export function createWebhookAdapter(options: {
  signingSecret: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): ChannelAdapter {
  return {
    channel: "webhook",
    async deliver(message: OutboundMessage) {
      if (blockedTarget(message.recipient)) {
        return { ok: false, retryable: false, status: 400, error: "webhook target is not allowed" };
      }
      const body = JSON.stringify({
        id: message.deliveryId,
        type: message.type,
        data: message.data,
      });
      try {
        const response = await (options.fetchImpl ?? fetch)(message.recipient, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": "notify-hub",
            "x-hub-signature-256": signBody(options.signingSecret, body),
          },
          body,
          signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        });
        if (response.ok) {
          return { ok: true, providerId: response.headers.get("x-request-id") ?? `webhook.${message.deliveryId}` };
        }
        const text = await response.text();
        return resultFromStatus(response.status, text.slice(0, 300) || response.statusText);
      } catch (error) {
        return {
          ok: false,
          retryable: true,
          status: 0,
          error: error instanceof Error ? error.message : "webhook request failed",
        };
      }
    },
  };
}
