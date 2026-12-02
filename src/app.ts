import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import type { Config } from "./config.js";
import { createPool, migrate } from "./db.js";
import { registerEventRoutes } from "./http/events.js";
import { registerObservabilityRoutes } from "./http/observability.js";
import { createQueue } from "./queue.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export async function createApp(config: Config): Promise<FastifyInstance> {
  const pool = createPool(config.databaseUrl);
  const queue = createQueue(config);
  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  await migrate(pool);

  const app = Fastify({ logger: config.log });
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
    const raw = body as Buffer;
    request.rawBody = raw;
    try {
      done(null, raw.length ? JSON.parse(raw.toString("utf8")) : {});
    } catch (error) {
      done(error as Error, undefined);
    }
  });

  app.addHook("onClose", async () => {
    await queue.close();
    redis.disconnect();
    await pool.end();
  });

  await app.register(fastifyStatic, {
    root: join(dirname(fileURLToPath(import.meta.url)), "../public"),
  });
  registerEventRoutes(app, { config, pool, queue });
  registerObservabilityRoutes(app, { pool, queue, redis });
  return app;
}
