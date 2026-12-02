import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Config } from "../config.js";
import { acceptEvent } from "../repository.js";
import type { Queue } from "bullmq";
import type { DeliveryJobData } from "../queue.js";
import { verifySignature } from "../signature.js";
import type pg from "pg";

const eventSchema = z
  .object({
    type: z.string().trim().min(1).max(120),
    channel: z.enum(["whatsapp", "email", "webhook"]),
    recipient: z.string().trim().min(1).max(500),
    template: z.string().trim().min(1).max(120).optional(),
    data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.channel === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.recipient)) {
      ctx.addIssue({ code: "custom", message: "recipient must be an email address", path: ["recipient"] });
    }
    if (value.channel === "whatsapp" && !/^\+?[1-9]\d{7,14}$/.test(value.recipient)) {
      ctx.addIssue({ code: "custom", message: "recipient must be an E.164 phone number", path: ["recipient"] });
    }
    if (value.channel === "webhook") {
      try {
        const url = new URL(value.recipient);
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("bad protocol");
      } catch {
        ctx.addIssue({ code: "custom", message: "recipient must be an http(s) URL", path: ["recipient"] });
      }
    }
  });

export function registerEventRoutes(app: FastifyInstance, deps: { config: Config; pool: pg.Pool; queue: Queue<DeliveryJobData> }): void {
  app.post("/api/v1/events", async (request, reply) => {
    const raw = request.rawBody;
    if (!raw) return reply.code(400).send({ error: "body_required" });
    const signature = request.headers["x-hub-signature-256"];
    if (!verifySignature(deps.config.ingestSecret, raw, typeof signature === "string" ? signature : undefined)) {
      return reply.code(401).send({ error: "invalid_signature" });
    }
    const idempotencyKey = request.headers["idempotency-key"];
    if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 8 || idempotencyKey.length > 200) {
      return reply.code(400).send({ error: "idempotency_key_required" });
    }
    const parsed = eventSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_event", details: parsed.error.issues.map((issue) => issue.message) });
    }
    const accepted = await acceptEvent(deps.pool, deps.queue, raw, parsed.data, idempotencyKey.trim());
    if (accepted.conflict) return reply.code(409).send({ error: "idempotency_conflict" });
    return reply.code(202).send({
      eventId: accepted.eventId,
      deliveryId: accepted.deliveryId,
      status: accepted.status,
      duplicate: accepted.duplicate,
    });
  });
}
