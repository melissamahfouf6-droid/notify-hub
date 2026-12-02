import { UnrecoverableError, Worker } from "bullmq";
import { createAdapters } from "./adapters/index.js";
import { delayForAttempt } from "./backoff.js";
import { loadConfig, redisConnection, type Config } from "./config.js";
import { createPool, migrate } from "./db.js";
import type { DeliveryJobData } from "./queue.js";
import { getDeliveryJob, markDead, markDelivered, markRetrying, markSending, recordAttempt } from "./repository.js";

export async function startWorker(config: Config) {
  const pool = createPool(config.databaseUrl);
  await migrate(pool);
  const adapters = createAdapters(config);
  const worker = new Worker<DeliveryJobData>(
    config.queueName,
    async (job) => {
      const delivery = await getDeliveryJob(pool, job.data.deliveryId);
      if (!delivery) throw new UnrecoverableError(`delivery ${job.data.deliveryId} does not exist`);
      if (delivery.status === "delivered") return;
      await markSending(pool, delivery.deliveryId);
      const started = Date.now();
      const result = await adapters[delivery.channel].deliver({
        deliveryId: delivery.deliveryId,
        type: delivery.type,
        channel: delivery.channel,
        recipient: delivery.recipient,
        template: delivery.template,
        data: delivery.data,
      });
      const durationMs = Date.now() - started;
      const attempt = job.attemptsMade + 1;
      if (result.ok) {
        await recordAttempt(pool, {
          deliveryId: delivery.deliveryId,
          attempt,
          statusCode: 200,
          retryable: false,
          error: null,
          durationMs,
        });
        await markDelivered(pool, delivery.deliveryId, result.providerId);
        return;
      }
      const maxAttempts = job.opts.attempts ?? 1;
      const final = !result.retryable || attempt >= maxAttempts;
      await recordAttempt(pool, {
        deliveryId: delivery.deliveryId,
        attempt,
        statusCode: result.status,
        retryable: result.retryable && !final,
        error: result.error,
        durationMs,
      });
      if (final) {
        await markDead(pool, delivery.deliveryId, result.error, { deliveryId: delivery.deliveryId, channel: delivery.channel });
        throw new UnrecoverableError(result.error);
      }
      await markRetrying(pool, delivery.deliveryId, result.error);
      throw new Error(result.error);
    },
    {
      connection: redisConnection(config.redisUrl),
      concurrency: 8,
      settings: {
        backoffStrategy: (attemptsMade: number) => delayForAttempt(config.retryScheduleMs, attemptsMade),
      },
    },
  );

  return {
    worker,
    async close() {
      await worker.close();
      await pool.end();
    },
  };
}

if (process.argv[1] && fileIsEntrypoint(process.argv[1])) {
  const config = loadConfig();
  const running = await startWorker(config);
  const shutdown = async () => {
    await running.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

function fileIsEntrypoint(argvPath: string): boolean {
  return argvPath.endsWith("worker.ts") || argvPath.endsWith("worker.js");
}
