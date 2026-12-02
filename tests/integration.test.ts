import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signBody } from "../src/signature.js";
import { startWorker } from "../src/worker.js";

const config = loadConfig({
  ...process.env,
  NODE_ENV: "test",
  DATABASE_URL: "postgres://notify:notify@127.0.0.1:54329/notify",
  REDIS_URL: "redis://127.0.0.1:63799",
  INGEST_HMAC_SECRET: "dev-ingest-secret",
  WEBHOOK_SIGNING_SECRET: "dev-webhook-secret",
  RETRY_SCHEDULE_MS: "200,400,800",
  QUEUE_NAME: "deliveries-test",
  WHATSAPP_MODE: "sandbox",
  SMTP_HOST: "",
});

let app: FastifyInstance;
let worker: Awaited<ReturnType<typeof startWorker>>;
let probe: Server;
let probeUrl = "";
const calls: Array<{ at: number; status: number; signature: string | undefined; body: string }> = [];
let mode: "ok" | "retry" | "permanent" = "ok";

async function listen(): Promise<void> {
  probe = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const attempt = calls.length + 1;
      const status = mode === "permanent" ? 400 : mode === "retry" && attempt < 3 ? 503 : 200;
      calls.push({
        at: Date.now(),
        status,
        signature: request.headers["x-hub-signature-256"] as string | undefined,
        body,
      });
      response.writeHead(status);
      response.end(status === 200 ? "ok" : "no");
    });
  });
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address() as AddressInfo;
  probeUrl = `http://127.0.0.1:${address.port}/hooks`;
}

async function postEvent(body: unknown, key = randomUUID(), secret = "dev-ingest-secret") {
  const raw = JSON.stringify(body);
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/events",
    headers: {
      "content-type": "application/json",
      "idempotency-key": key,
      "x-hub-signature-256": signBody(secret, raw),
    },
    payload: raw,
  });
  return { response, raw, key };
}

async function waitForStatus(deliveryId: string, status: string) {
  const started = Date.now();
  while (Date.now() - started < 8_000) {
    const listed = await app.inject({ method: "GET", url: "/api/v1/deliveries" });
    const rows = listed.json().deliveries as Array<{ id: string; status: string; attempts: number }>;
    const row = rows.find((item) => item.id === deliveryId);
    if (row?.status === status) return row;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`delivery ${deliveryId} did not reach ${status}`);
}

beforeAll(async () => {
  await listen();
  app = await createApp(config);
  worker = await startWorker(config);
});

beforeEach(async () => {
  calls.length = 0;
  mode = "ok";
  await app.inject({ method: "GET", url: "/api/v1/health" });
  const pool = (await import("pg")).default.Pool;
  const client = new pool({ connectionString: config.databaseUrl });
  await client.query("TRUNCATE delivery_attempts, dead_letters, deliveries, events, idempotency_keys CASCADE");
  await client.end();
  const { Queue } = await import("bullmq");
  const { redisConnection } = await import("../src/config.js");
  const queue = new Queue(config.queueName, { connection: redisConnection(config.redisUrl) });
  await queue.obliterate({ force: true });
  await queue.close();
});

afterAll(async () => {
  await worker.close();
  await app.close();
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
});

describe("event intake and delivery", () => {
  it("rejects a missing or wrong signature", async () => {
    const raw = JSON.stringify({
      type: "order.confirmed",
      channel: "email",
      recipient: "buyer@example.com",
      template: "order_confirmed",
      data: { name: "Lina", orderId: "SO-1044" },
    });
    const missing = await app.inject({
      method: "POST",
      url: "/api/v1/events",
      headers: { "content-type": "application/json", "idempotency-key": "signature-missing-key" },
      payload: raw,
    });
    expect(missing.statusCode).toBe(401);
    const wrong = await app.inject({
      method: "POST",
      url: "/api/v1/events",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "signature-wrong-key",
        "x-hub-signature-256": signBody("other-secret", raw),
      },
      payload: raw,
    });
    expect(wrong.statusCode).toBe(401);
  });

  it("deduplicates the same idempotency key and rejects a reused key with a different body", async () => {
    const body = {
      type: "order.confirmed",
      channel: "email",
      recipient: "buyer@example.com",
      template: "order_confirmed",
      data: { name: "Lina", orderId: "SO-1044" },
    };
    const key = "same-order-SO-1044";
    const first = await postEvent(body, key);
    const second = await postEvent(body, key);
    expect(first.response.statusCode).toBe(202);
    expect(second.response.statusCode).toBe(202);
    expect(second.response.json().eventId).toBe(first.response.json().eventId);
    expect(second.response.json().duplicate).toBe(true);
    const conflict = await postEvent({ ...body, data: { name: "Lina", orderId: "SO-9" } }, key);
    expect(conflict.response.statusCode).toBe(409);
    await waitForStatus(first.response.json().deliveryId, "delivered");
    const listed = await app.inject({ method: "GET", url: "/api/v1/deliveries" });
    const rows = listed.json().deliveries as unknown[];
    expect(rows).toHaveLength(1);
  });

  it("retries transient webhook failures on the short test schedule, then delivers", async () => {
    mode = "retry";
    const posted = await postEvent({
      type: "order.confirmed",
      channel: "webhook",
      recipient: probeUrl,
      data: { orderId: "SO-1044" },
    });
    expect(posted.response.statusCode).toBe(202);
    const row = await waitForStatus(posted.response.json().deliveryId, "delivered");
    expect(row.attempts).toBe(3);
    expect(calls.map((call) => call.status)).toEqual([503, 503, 200]);
    expect(calls[1]!.at - calls[0]!.at).toBeGreaterThanOrEqual(150);
    expect(calls[2]!.at - calls[1]!.at).toBeGreaterThanOrEqual(300);
    const signature = createHmac("sha256", "dev-webhook-secret").update(calls[2]!.body).digest("hex");
    expect(calls[2]!.signature).toBe(`sha256=${signature}`);
  });

  it("dead-letters a permanent failure and replays it", async () => {
    mode = "permanent";
    const posted = await postEvent({
      type: "order.confirmed",
      channel: "webhook",
      recipient: probeUrl,
      data: { orderId: "SO-9" },
    });
    await waitForStatus(posted.response.json().deliveryId, "dead");
    expect(calls).toHaveLength(1);
    const letters = await app.inject({ method: "GET", url: "/api/v1/dead-letters" });
    const open = letters.json().deadLetters as Array<{ id: string; replayed_at: string | null }>;
    expect(open).toHaveLength(1);
    mode = "ok";
    const replay = await app.inject({ method: "POST", url: `/api/v1/dead-letters/${open[0]!.id}/replay` });
    expect(replay.statusCode).toBe(202);
    await waitForStatus(posted.response.json().deliveryId, "delivered");
  });

  it("delivers a sandbox WhatsApp message without calling a provider", async () => {
    const posted = await postEvent({
      type: "order.confirmed",
      channel: "whatsapp",
      recipient: "+96550000001",
      template: "order_confirmed",
      data: { name: "Lina", orderId: "SO-1044" },
    });
    const row = await waitForStatus(posted.response.json().deliveryId, "delivered");
    expect(row.attempts).toBe(1);
    const listed = await app.inject({ method: "GET", url: "/api/v1/deliveries" });
    const match = (listed.json().deliveries as Array<{ id: string; provider_id: string }>).find((item) => item.id === row.id);
    expect(match?.provider_id.startsWith("wamid.sandbox.")).toBe(true);
  });
});
