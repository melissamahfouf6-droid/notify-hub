import type { FastifyInstance } from "fastify";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type pg from "pg";
import type { DeliveryJobData } from "../queue.js";
import { listDeadLetters, listDeliveries, replayDeadLetter, stats } from "../repository.js";

export function registerObservabilityRoutes(app: FastifyInstance, deps: { pool: pg.Pool; queue: Queue<DeliveryJobData>; redis: Redis }): void {
  app.get("/api/v1/health", async () => {
    await deps.pool.query("SELECT 1");
    const redis = await deps.redis.ping();
    return { status: "ok", redis };
  });

  app.get("/api/v1/stats", async () => stats(deps.pool));

  app.get("/api/v1/deliveries", async () => {
    const deliveries = await listDeliveries(deps.pool);
    return { deliveries };
  });

  app.get("/api/v1/dead-letters", async () => {
    const deadLetters = await listDeadLetters(deps.pool);
    return { deadLetters };
  });

  app.post<{ Params: { id: string } }>("/api/v1/dead-letters/:id/replay", async (request, reply) => {
    const ok = await replayDeadLetter(deps.pool, deps.queue, request.params.id);
    if (!ok) return reply.code(404).send({ error: "dead_letter_not_found" });
    return reply.code(202).send({ replayed: true });
  });
}
