# Notify Hub

An event intake that accepts a business event once, then delivers it through WhatsApp, email, or a signed customer webhook. Provider timeouts are retried. Permanent failures land in a dead-letter queue that can be replayed from the status page.

## Flow

```mermaid
flowchart TD
  source[Upstream system] --> intake["POST /api/v1/events"]
  intake --> hmac[HMAC check]
  hmac --> key[Idempotency key]
  key --> db[(PostgreSQL)]
  key --> queue[(Redis / BullMQ)]
  queue --> worker[Delivery worker]
  worker --> whatsapp[WhatsApp adapter]
  worker --> email[SMTP adapter]
  worker --> hook[Signed webhook adapter]
  worker -->|429, 502, 503| wait["Wait 1m, then 5m, then 15m"]
  wait --> worker
  worker -->|permanent failure or retries exhausted| dlq[Dead-letter row]
  dlq --> replay[Replay]
  replay --> queue
```

The API returns as soon as the event is stored and queued. A duplicate `Idempotency-Key` with the same body returns the original event and does not send another message. The same key with a different body returns `409`.

## Retries and the dead-letter queue

The worker makes one attempt plus three retries. After a `429`, `502`, `503`, or `504`, BullMQ waits 1 minute, then 5 minutes, then 15 minutes. A `4xx` response, other than `429`, is permanent: the delivery is marked dead immediately and no further attempt is made.

Each failed or exhausted delivery is inserted into `dead_letters`. `POST /api/v1/dead-letters/:id/replay` marks that row replayed and queues the delivery again. The status page has the same action on each open row.

`RETRY_SCHEDULE_MS` overrides the three delays. Tests set it to a few hundred milliseconds so the backoff behavior can be observed without waiting 21 minutes. Production compose leaves the default `60000,300000,900000`.

## Channels

| Channel | What it sends |
| --- | --- |
| `whatsapp` | A WhatsApp Cloud API template payload. `WHATSAPP_MODE=sandbox` records a fake provider id and does not call Meta. `live` posts to `WHATSAPP_API_URL` with `WHATSAPP_TOKEN`. |
| `email` | A rendered template. Without `SMTP_HOST`, the message is captured locally. Compose points the worker at Mailpit on port 1025, with the inbox at `http://127.0.0.1:8025`. |
| `webhook` | A JSON body posted to the recipient URL, signed with `X-Hub-Signature-256`. Targets `169.254.169.254` and `metadata.google.internal` are refused. |

Outbound webhook signatures use `WEBHOOK_SIGNING_SECRET`. Ingest signatures use `INGEST_HMAC_SECRET`. Both are `sha256=<hex>` over the raw body.

## API

`POST /api/v1/events`

Headers: `Idempotency-Key`, `X-Hub-Signature-256: sha256=<hex>`.

```json
{
  "type": "order.confirmed",
  "channel": "email",
  "recipient": "buyer@example.com",
  "template": "order_confirmed",
  "data": { "name": "Lina", "orderId": "SO-1044" }
}
```

`202` returns `eventId`, `deliveryId`, `status`, and `duplicate`. `401` means the signature did not match. `409` means the idempotency key was reused for a different body.

```bash
body='{"type":"order.confirmed","channel":"email","recipient":"buyer@example.com","template":"order_confirmed","data":{"name":"Lina","orderId":"SO-1044"}}'
curl -sS -D- http://127.0.0.1:4721/api/v1/events \
  -H 'content-type: application/json' \
  -H 'idempotency-key: order-SO-1044' \
  -H 'x-hub-signature-256: sha256=a096b16dbf6631f657dc35ef7a911cf66ce8725b2fe1420f00385b58ecc99074' \
  --data "$body"
```

That signature matches `INGEST_HMAC_SECRET=dev-ingest-secret` and the body above, with no extra whitespace.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | Delivery status page |
| `GET` | `/api/v1/health` | Postgres and Redis |
| `GET` | `/api/v1/stats` | Median latency, retry count, channel health |
| `GET` | `/api/v1/deliveries` | Recent deliveries |
| `GET` | `/api/v1/dead-letters` | Dead letters, including replayed rows |
| `POST` | `/api/v1/dead-letters/:id/replay` | Queue the delivery again |

Channel health is `healthy` when the latest delivery for that channel was delivered, `degraded` while work is in flight, `down` when the latest row is dead, and `idle` when the channel has not been used.

## Run it

Postgres and Redis are enough for the API, the worker, and the tests. The sample database password is for local use.

```bash
cp .env.example .env
docker compose up -d postgres redis
npm install
npm test
npm run dev
npm run worker
```

The status page is `http://127.0.0.1:4721`.

To run the API and worker in containers, with Mailpit:

```bash
docker compose --profile app up --build
```

## Tests

`npm test` covers the production delay schedule, HMAC verification, the WhatsApp payload, signed webhooks, idempotency, a `503` retry that then succeeds, and a permanent failure that is dead-lettered and replayed.

## Layout

```
src/http            intake and status routes
src/repository.ts   idempotency, delivery rows, dead letters
src/queue.ts        BullMQ producer
src/worker.ts       attempts, backoff, dead-letter writes
src/adapters        WhatsApp, SMTP, outbound webhooks
public              status page
```
