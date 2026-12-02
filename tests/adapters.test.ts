import { describe, expect, it } from "vitest";
import { renderTemplate } from "../src/adapters/email.js";
import { formatWhatsAppPayload } from "../src/adapters/whatsapp.js";
import { createWebhookAdapter } from "../src/adapters/webhook.js";
import { signBody } from "../src/signature.js";

describe("channel adapters", () => {
  it("formats a WhatsApp template payload", () => {
    const payload = formatWhatsAppPayload({
      deliveryId: "d1",
      type: "order.confirmed",
      channel: "whatsapp",
      recipient: "+96550000001",
      template: "order_confirmed",
      data: { name: "Lina", orderId: "SO-1044" },
    });
    expect(payload.messaging_product).toBe("whatsapp");
    expect(payload.to).toBe("96550000001");
    expect(payload.template.name).toBe("order_confirmed");
    expect(payload.template.components[0]?.parameters.map((item) => item.text)).toEqual(["Lina", "SO-1044"]);
  });

  it("fills an email template", () => {
    const rendered = renderTemplate("order_confirmed", { name: "Lina", orderId: "SO-1044" }, "order.confirmed");
    expect(rendered.subject).toBe("Order SO-1044 is confirmed");
    expect(rendered.text).toContain("Hello Lina");
  });

  it("signs outbound webhooks and classifies provider status", async () => {
    const seen: { signature?: string; body?: string } = {};
    const adapter = createWebhookAdapter({
      signingSecret: "dev-webhook-secret",
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        seen.signature = new Headers(init?.headers).get("x-hub-signature-256") ?? undefined;
        seen.body = String(init?.body);
        return new Response("no", { status: 503 });
      }) as typeof fetch,
    });
    const result = await adapter.deliver({
      deliveryId: "d1",
      type: "order.confirmed",
      channel: "webhook",
      recipient: "https://customer.example/hooks",
      template: null,
      data: { orderId: "SO-1044" },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.retryable).toBe(true);
      expect(result.status).toBe(503);
    }
    expect(seen.signature).toBe(signBody("dev-webhook-secret", seen.body ?? ""));
  });
});
