import { Queue } from "bullmq";
import { redisConnection, type Config } from "./config.js";

export type DeliveryJobData = { deliveryId: string };

export function createQueue(config: Config): Queue<DeliveryJobData> {
  return new Queue<DeliveryJobData>(config.queueName, {
    connection: redisConnection(config.redisUrl),
    defaultJobOptions: {
      attempts: config.retryScheduleMs.length + 1,
      backoff: { type: "custom" },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    },
  });
}

export async function enqueueDelivery(queue: Queue<DeliveryJobData>, deliveryId: string, jobId?: string): Promise<void> {
  try {
    await queue.add("deliver", { deliveryId }, { jobId: jobId ?? `delivery-${deliveryId}` });
  } catch (error) {
    if (error instanceof Error && /already exists/i.test(error.message)) return;
    throw error;
  }
}
