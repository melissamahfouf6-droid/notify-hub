import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import type { Queue } from "bullmq";
import type { InboundEvent, DeliveryJob, EventData, Channel } from "./types.js";
import { enqueueDelivery, type DeliveryJobData } from "./queue.js";

export type AcceptedEvent = {
  conflict: false;
  duplicate: boolean;
  eventId: string;
  deliveryId: string;
  status: string;
};

export async function acceptEvent(
  pool: pg.Pool,
  queue: Queue<DeliveryJobData>,
  raw: Buffer,
  event: InboundEvent,
  idempotencyKey: string,
): Promise<AcceptedEvent | { conflict: true }> {
  const requestHash = createHash("sha256").update(raw).digest("hex");
  const eventId = randomUUID();
  const deliveryId = randomUUID();
  const client = await pool.connect();
  let enqueueId: string = deliveryId;
  let duplicate = false;
  let status = "queued";
  let resolvedEventId: string = eventId;
  try {
    await client.query("BEGIN");
    const inserted = await client.query<{ event_id: string }>(
      `INSERT INTO idempotency_keys (key, request_hash, event_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (key) DO NOTHING
       RETURNING event_id`,
      [idempotencyKey, requestHash, eventId],
    );
    if (inserted.rowCount === 0) {
      const existing = await client.query<{
        request_hash: string;
        event_id: string;
        delivery_id: string;
        status: string;
      }>(
        `SELECT k.request_hash, k.event_id, d.id AS delivery_id, d.status
         FROM idempotency_keys k
         JOIN deliveries d ON d.event_id = k.event_id
         WHERE k.key = $1`,
        [idempotencyKey],
      );
      await client.query("COMMIT");
      const row = existing.rows[0];
      if (!row) throw new Error("idempotency key has no delivery");
      if (row.request_hash !== requestHash) return { conflict: true };
      enqueueId = row.delivery_id;
      resolvedEventId = row.event_id;
      status = row.status;
      duplicate = true;
    } else {
      await client.query(
        `INSERT INTO events (id, type, channel, recipient, template, payload)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [eventId, event.type, event.channel, event.recipient, event.template ?? null, JSON.stringify(event)],
      );
      await client.query(
        `INSERT INTO deliveries (id, event_id, channel, status) VALUES ($1, $2, $3, 'queued')`,
        [deliveryId, eventId, event.channel],
      );
      await client.query("COMMIT");
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await enqueueDelivery(queue, enqueueId);
  return { conflict: false, duplicate, eventId: resolvedEventId, deliveryId: enqueueId, status };
}

export async function getDeliveryJob(pool: pg.Pool, deliveryId: string): Promise<DeliveryJob | null> {
  const result = await pool.query<{
    id: string;
    status: string;
    attempts: number;
    type: string;
    channel: Channel;
    recipient: string;
    template: string | null;
    payload: { data?: EventData };
  }>(
    `SELECT d.id, d.status, d.attempts, e.type, e.channel, e.recipient, e.template, e.payload
     FROM deliveries d
     JOIN events e ON e.id = d.event_id
     WHERE d.id = $1`,
    [deliveryId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    deliveryId: row.id,
    status: row.status,
    attempts: row.attempts,
    type: row.type,
    channel: row.channel,
    recipient: row.recipient,
    template: row.template,
    data: row.payload.data ?? {},
  };
}

export async function markSending(pool: pg.Pool, deliveryId: string): Promise<void> {
  await pool.query(`UPDATE deliveries SET status = 'sending', updated_at = now() WHERE id = $1 AND status <> 'delivered'`, [
    deliveryId,
  ]);
}

export async function recordAttempt(
  pool: pg.Pool,
  input: { deliveryId: string; attempt: number; statusCode: number | null; retryable: boolean; error: string | null; durationMs: number },
): Promise<void> {
  await pool.query(
    `INSERT INTO delivery_attempts (id, delivery_id, attempt, status_code, retryable, error, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [randomUUID(), input.deliveryId, input.attempt, input.statusCode, input.retryable, input.error, input.durationMs],
  );
  await pool.query(`UPDATE deliveries SET attempts = $2, last_error = $3, updated_at = now() WHERE id = $1`, [
    input.deliveryId,
    input.attempt,
    input.error,
  ]);
}

export async function markDelivered(pool: pg.Pool, deliveryId: string, providerId: string): Promise<void> {
  await pool.query(
    `UPDATE deliveries
     SET status = 'delivered', provider_id = $2, delivered_at = now(), last_error = NULL, updated_at = now()
     WHERE id = $1`,
    [deliveryId, providerId],
  );
}

export async function markRetrying(pool: pg.Pool, deliveryId: string, error: string): Promise<void> {
  await pool.query(`UPDATE deliveries SET status = 'retrying', last_error = $2, updated_at = now() WHERE id = $1`, [
    deliveryId,
    error,
  ]);
}

export async function markDead(pool: pg.Pool, deliveryId: string, reason: string, payload: unknown): Promise<void> {
  await pool.query(`UPDATE deliveries SET status = 'dead', last_error = $2, updated_at = now() WHERE id = $1`, [deliveryId, reason]);
  await pool.query(
    `INSERT INTO dead_letters (id, delivery_id, reason, payload)
     SELECT $1, $2, $3, $4::jsonb
     WHERE NOT EXISTS (
       SELECT 1 FROM dead_letters WHERE delivery_id = $2 AND replayed_at IS NULL
     )`,
    [randomUUID(), deliveryId, reason, JSON.stringify(payload)],
  );
}

export async function listDeliveries(pool: pg.Pool, limit = 50) {
  const result = await pool.query(
    `SELECT d.id, d.event_id, e.type, e.recipient, d.channel, d.status, d.attempts, d.last_error,
            d.provider_id, d.queued_at, d.delivered_at
     FROM deliveries d
     JOIN events e ON e.id = d.event_id
     ORDER BY d.queued_at DESC
     LIMIT $1`,
    [limit],
  );
  return result.rows;
}

export async function listDeadLetters(pool: pg.Pool) {
  const result = await pool.query(
    `SELECT dl.id, dl.delivery_id, dl.reason, dl.created_at, dl.replayed_at, e.type, e.recipient, d.channel
     FROM dead_letters dl
     JOIN deliveries d ON d.id = dl.delivery_id
     JOIN events e ON e.id = d.event_id
     ORDER BY dl.created_at DESC
     LIMIT 50`,
  );
  return result.rows;
}

export async function replayDeadLetter(pool: pg.Pool, queue: Queue<DeliveryJobData>, id: string): Promise<boolean> {
  const result = await pool.query<{ delivery_id: string }>(
    `UPDATE dead_letters SET replayed_at = now()
     WHERE id = $1 AND replayed_at IS NULL
     RETURNING delivery_id`,
    [id],
  );
  const row = result.rows[0];
  if (!row) return false;
  await pool.query(`UPDATE deliveries SET status = 'queued', last_error = NULL, updated_at = now() WHERE id = $1`, [row.delivery_id]);
  await enqueueDelivery(queue, row.delivery_id, `delivery-${row.delivery_id}-replay-${Date.now()}`);
  return true;
}

export async function stats(pool: pg.Pool) {
  const totals = await pool.query<{ p50_ms: string | null; retries: string }>(
    `SELECT coalesce(percentile_cont(0.5) WITHIN GROUP (
        ORDER BY extract(epoch FROM (delivered_at - queued_at)) * 1000
      ), 0)::float AS p50_ms,
      coalesce(sum(GREATEST(attempts - 1, 0)), 0)::int AS retries
     FROM deliveries`,
  );
  const grouped = await pool.query<{ channel: Channel; delivered: number; dead: number; in_flight: number }>(
    `SELECT channel,
        count(*) FILTER (WHERE status = 'delivered')::int AS delivered,
        count(*) FILTER (WHERE status = 'dead')::int AS dead,
        count(*) FILTER (WHERE status IN ('queued', 'sending', 'retrying'))::int AS in_flight
     FROM deliveries
     GROUP BY channel`,
  );
  const latest = await pool.query<{ channel: Channel; status: string }>(
    `SELECT DISTINCT ON (channel) channel, status
     FROM deliveries
     ORDER BY channel, updated_at DESC`,
  );
  const byChannel = new Map(grouped.rows.map((row) => [row.channel, row]));
  const healthByChannel = new Map(latest.rows.map((row) => [row.channel, row.status]));
  const channels: Channel[] = ["whatsapp", "email", "webhook"];
  return {
    latencyP50Ms: Number(totals.rows[0]?.p50_ms ?? 0),
    retries: Number(totals.rows[0]?.retries ?? 0),
    channels: channels.map((channel) => {
      const row = byChannel.get(channel);
      const last = healthByChannel.get(channel);
      const health = !last ? "idle" : last === "delivered" ? "healthy" : last === "dead" ? "down" : "degraded";
      return {
        channel,
        delivered: Number(row?.delivered ?? 0),
        dead: Number(row?.dead ?? 0),
        inFlight: Number(row?.in_flight ?? 0),
        health,
      };
    }),
  };
}
