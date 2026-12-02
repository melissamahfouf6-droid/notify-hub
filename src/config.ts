export type Config = {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  ingestSecret: string;
  webhookSecret: string;
  retryScheduleMs: number[];
  queueName: string;
  whatsappMode: "sandbox" | "live";
  whatsappApiUrl: string;
  whatsappToken: string;
  smtpHost: string;
  smtpPort: number;
  smtpFrom: string;
  log: boolean;
};

export const PRODUCTION_RETRY_SCHEDULE_MS = [60_000, 300_000, 900_000];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const schedule = (env.RETRY_SCHEDULE_MS ?? "60000,300000,900000")
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isFinite(value) && value >= 0);
  if (schedule.length === 0) {
    throw new Error("RETRY_SCHEDULE_MS must list at least one delay");
  }
  const mode = env.WHATSAPP_MODE === "live" ? "live" : "sandbox";
  return {
    port: Number(env.PORT ?? 4721),
    databaseUrl: env.DATABASE_URL ?? "postgres://notify:notify@127.0.0.1:54329/notify",
    redisUrl: env.REDIS_URL ?? "redis://127.0.0.1:63799",
    ingestSecret: env.INGEST_HMAC_SECRET ?? "dev-ingest-secret",
    webhookSecret: env.WEBHOOK_SIGNING_SECRET ?? "dev-webhook-secret",
    retryScheduleMs: schedule,
    queueName: env.QUEUE_NAME ?? "deliveries",
    whatsappMode: mode,
    whatsappApiUrl: env.WHATSAPP_API_URL ?? "",
    whatsappToken: env.WHATSAPP_TOKEN ?? "",
    smtpHost: env.SMTP_HOST ?? "",
    smtpPort: Number(env.SMTP_PORT ?? 1025),
    smtpFrom: env.SMTP_FROM ?? "Notify Hub <notify@localhost>",
    log: env.NODE_ENV !== "test",
  };
}

export function redisConnection(url: string): { host: string; port: number; maxRetriesPerRequest: null } {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 6379),
    maxRetriesPerRequest: null,
  };
}
