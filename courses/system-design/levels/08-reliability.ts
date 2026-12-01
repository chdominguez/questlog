import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";

// Objectives: bound every remote call with timeouts, safe retries and breakers; get exactly-once effects from at-least-once delivery with dedupe and an outbox; rate-limit fairly; plan recovery with RPO and RTO; observe and secure the system.

const BACKOFF = `// "Full jitter": wait a random time below an exponentially growing cap.
function backoffMs(attempt: number, baseMs = 100, capMs = 10_000) {
  return Math.random() * Math.min(capMs, baseMs * 2 ** attempt);
}
// caps: attempt 0 → 100 ms, 1 → 200 ms, 2 → 400 ms, … up to 10 s`;

const BREAKER = `flowchart LR
  C["Closed: calls pass"] -->|failures over the threshold| O["Open: fail fast"]
  O -->|cool-down ends| H["Half-open: one probe"]
  H -->|probe succeeds| C
  H -->|probe fails| O`;

const OUTBOX = `BEGIN;
WITH paid AS (  -- already paid: 0 rows, so no event
  UPDATE orders SET status = 'paid' WHERE id = $1 AND status = 'pending'
  RETURNING id
)
INSERT INTO outbox (event_id, topic, payload)
SELECT gen_random_uuid(), 'order.paid', jsonb_build_object('order_id', id) FROM paid;
COMMIT;`;

const OUTBOX_FLOW = `flowchart LR
  H["API handler"] -->|one transaction| DB[("Postgres: orders + outbox")]
  R["Relay"] -->|reads unpublished rows| DB
  R -->|publishes| Q["Queue or broker"]
  Q -->|at least once| C["Consumer"]
  C -->|dedupes on event_id| CDB[("Consumer database")]`;

const RATE = `// Fixed window: 100 requests per minute per tenant.
const window = Math.floor(Date.now() / 60_000);
const key = \`rl:\${tenantId}:\${window}\`;
const [count] = await redis.multi().incr(key).expire(key, 60).exec(); // atomic: no key without a TTL
if (Number(count) > 100) {
  const retryAfter = 60 - (Math.floor(Date.now() / 1000) % 60);
  return problem(429, { headers: { "Retry-After": String(retryAfter) } });
}`;

const MULTI_AZ = `flowchart LR
  LB["Load balancer"] --> A1["App, zone A"]
  LB --> A2["App, zone B"]
  A1 --> P[("Primary, zone A")]
  A2 --> P
  P -->|sync replication| S[("Standby, zone B")]
  P -->|WAL archive and nightly snapshots| B[("Backups in object storage")]`;

const level: Level = {
  id: "08-reliability",
  order: 8,
  title: "Reliability",
  theory: [
    {
      title: "Timeouts and retries",
      tip: "A call without a timeout is a thread you might never get back.",
      blocks: [
        {
          kind: "md",
          text: `- Every network call gets a timeout, shorter than the caller's own deadline. Many client libraries default to none, so one hung dependency can hold every thread.
- Retry only what is safe: idempotent operations, or writes that carry an idempotency key. Retry timeouts, \`429\`, \`502\`, \`503\` and \`504\`; never \`400\` or \`422\`.
- Back off exponentially, with jitter, so a thousand clients don't retry in the same millisecond:`,
        },
        { kind: "code", lang: "ts", src: BACKOFF, title: "Exponential backoff with full jitter", highlight: hl(BACKOFF, "Math.random()") },
        {
          kind: "md",
          text: `- **Retry budgets**: at most 3 attempts per request, and retries under about 10% of a client's traffic. Retry at one layer only: three layers with 3 attempts each turn one failure into 27 calls.
- **Circuit breaker**: after repeated failures, stop calling and fail fast for a cool-down, then let one probe through.
- **Bulkheads**: separate connection pools and limits per dependency, so a slow one can't take every thread.
- **Graceful degradation**: when recommendations are down, show the page without them.`,
        },
        { kind: "mermaid", src: BREAKER, caption: "A circuit breaker's three states" },
        {
          kind: "practice",
          challenge: {
            id: "08-p-amplify",
            type: "quiz",
            prompt: "Three services call each other in a chain, and the last one calls a database. Each service makes up to 3 attempts per call. The database is down. How many calls reach it for one user request?",
            options: ["27", "9", "3", "6"],
            answer: 0,
            explain: "Each layer multiplies the attempts below it: 3 × 3 × 3. Retry at one layer and cap retries with a budget, or retries turn an outage into an overload.",
          },
        },
      ],
      sources: [
        { url: "https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/", title: "AWS Builders' Library: Timeouts, retries and backoff with jitter" },
        { url: "https://sre.google/sre-book/handling-overload/", title: "Google SRE book: Handling overload" },
      ],
    },
    {
      title: "Exactly-once is a promise you can't make",
      tip: "Exactly-once delivery doesn't exist. Exactly-once effects do, when the receiver dedupes in the same transaction as the effect.",
      blocks: [
        {
          kind: "md",
          text: `A sender that gets no acknowledgment can't tell "never arrived" from "done, but the ack was lost". So it either gives up (at most once: may lose) or retries (at least once: may duplicate). What you can build is an exactly-once effect: at-least-once delivery plus a receiver that ignores duplicates.

- **Idempotency keys** stored with their result: a retried request gets the stored response replayed.
- **Idempotent consumers**: insert each \`event_id\` into a dedupe table in the same transaction as the effect, with \`ON CONFLICT DO NOTHING\`. Zero rows inserted means it was already handled.

**The dual-write problem.** Update the order, then publish \`order.paid\`: crash in between and the event is lost. Publish first and crash, and the event describes a change that never happened. The transactional outbox writes the event as a row in the same transaction:`,
        },
        { kind: "code", lang: "sql", src: OUTBOX, title: "The order and its event commit together", highlight: hl(OUTBOX, "INSERT INTO outbox") },
        { kind: "mermaid", src: OUTBOX_FLOW, caption: "The outbox pattern, from write to consumer" },
        {
          kind: "md",
          text: "A relay polls unpublished rows (or tails the WAL with change data capture), publishes them, then marks them published. If it crashes between publishing and marking, it publishes again, so consumers still dedupe on `event_id`.",
        },
      ],
      sources: [
        { url: "https://microservices.io/patterns/data/transactional-outbox.html", title: "Pattern: Transactional outbox" },
        { url: "https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/", title: "AWS Builders' Library: Making retries safe with idempotent APIs" },
      ],
    },
    {
      title: "Rate limiting",
      tip: "Limit per tenant, not only per IP: one customer's batch job shouldn't become everyone's outage.",
      blocks: [
        {
          kind: "md",
          text: `Rate limits stop abuse (credential stuffing, scraping), keep one tenant from starving the others, and protect what's behind you: the database and paid third-party APIs.

| Algorithm | How it works | Trade-off |
|---|---|---|
| Token bucket | Holds up to a *capacity* of tokens, refilled at a *rate* per second; each request takes one | Allows bursts up to capacity, then the steady rate |
| Fixed window | One counter per key per minute, reset at the boundary | Simplest; allows up to 2× the limit across a boundary |
| Sliding window log | A timestamp for each recent request | Exact; memory grows with traffic |
| Sliding window counter | Weighted mix of this window's and the last window's counts | Close to exact with two counters |`,
        },
        {
          kind: "drill",
          prompt: "Match each algorithm to its behavior.",
          pairs: [
            { left: "Token bucket", right: "Bursts up to capacity, then a steady refill rate" },
            { left: "Fixed window", right: "Counter resets each minute; 2× bursts at the boundary" },
            { left: "Sliding window log", right: "Stores every request's timestamp; exact" },
            { left: "Sliding window counter", right: "Weights in the previous window's count" },
          ],
        },
        {
          kind: "md",
          text: `- **Key** by API key, user or tenant for fairness, and by IP for unauthenticated routes such as login. Layer them: per IP at the edge, per tenant in the app.
- **Place** cheap, coarse limits at the gateway or load balancer, and limits that know the user, the tenant or the cost of a call in the app.
- **Share the counts** in Redis so every app instance sees the same requests, and make check-and-increment atomic:`,
        },
        { kind: "code", lang: "ts", src: RATE, title: "A fixed window in Redis", highlight: hl(RATE, "multi()", "Retry-After") },
        {
          kind: "md",
          text: "A token bucket needs a read, a refill calculation and a write, so it runs as a Lua script, which Redis executes atomically. Either way, answer `429 Too Many Requests` (RFC 6585) with `Retry-After` in seconds and a problem details body.",
        },
      ],
      sources: [{ url: "https://www.rfc-editor.org/rfc/rfc6585", title: "RFC 6585: Additional HTTP status codes (429)" }],
    },
    {
      title: "Surviving failures",
      tip: "A backup you have never restored is a hope, not a backup.",
      blocks: [
        { kind: "mermaid", src: MULTI_AZ, caption: "Two zones, a synchronous standby and backups off the database host" },
        {
          kind: "md",
          text: `- **Multi-AZ**: app servers in at least two availability zones behind the load balancer. The database primary replicates synchronously to a standby in another zone, with automatic failover in a minute or two.
- **Backups plus point-in-time recovery (PITR)**: nightly snapshots plus continuously archived WAL let you restore to any second in the retention window, such as the second before someone ran \`DELETE\` without a \`WHERE\`. A replica is not a backup: it replays the \`DELETE\` too.
- **RPO** (recovery point objective) is how much data you can afford to lose, measured in time. **RTO** (recovery time objective) is how long you can afford to be down.
- Test restores on a schedule and time them. That time is your real RTO.
- **Multi-region** only when an NFR demands it: surviving a region outage, data residency, or latency on another continent. Active-passive keeps an async replica and idle capacity in a second region, and loses the replication lag on failover. Active-active takes writes in both regions, so it must resolve conflicts or pin each user to a home region.

| Availability | Downtime per year |
|---|---|
| 99.9% | ≈ 8.8 h |
| 99.99% | ≈ 53 min |
| 99.999% | ≈ 5.3 min |`,
        },
        {
          kind: "practice",
          challenge: {
            id: "08-p-rpo-zero",
            type: "quiz",
            prompt: "Which setup gives an RPO near zero when one availability zone fails?",
            options: [
              "A synchronous standby in another zone",
              "Nightly snapshots to object storage",
              "An async replica in another region",
              "Daily logical dumps kept for 30 days",
            ],
            answer: 0,
            explain: "A synchronous standby has every commit before the client hears success, so failing over loses nothing. Snapshots lose up to a day, and an async replica loses whatever it hadn't received yet.",
          },
        },
      ],
    },
    {
      title: "See it and secure it",
      tip: "Alert on what users feel. Investigate with what the machines report.",
      blocks: [
        {
          kind: "md",
          text: `**Observe.**
- Logs: structured JSON with \`request_id\`, \`tenant_id\` and \`user_id\`. Metrics: counters and latency histograms. Traces: one request's spans across services.
- RED for every service: rate, errors, duration. USE for every resource: utilization, saturation, errors.
- An SLI is what you measure, such as the share of requests that succeed in under 300 ms. An SLO is the target: 99.9% over 30 days. The **error budget** is the rest: 0.1% of 30 days ≈ 43 minutes. Spend it on releases; when it's gone, slow down.
- Alert on symptoms users feel, such as error rate or a fast SLO burn, not on causes such as CPU at 80%.

**Secure.**

| Concern | Default |
|---|---|
| Authentication | Sessions in httpOnly cookies for the web app; OAuth 2.0 and OIDC for single sign-on and third parties; API keys for server-to-server |
| Authorization | Roles (RBAC) checked on every request; every query scoped by the \`tenant_id\` from the token |
| In transit and at rest | TLS everywhere, including inside your network; disks and backups encrypted with managed keys |
| Secrets | A secrets manager, with rotation; never in the repo or in images |
| Audit | An append-only log of who did what to which record, and when |
| Least privilege | Each service gets its own database user and cloud role, with only what it needs |`,
        },
      ],
      sources: [{ url: "https://sre.google/sre-book/service-level-objectives/", title: "Google SRE book: Service level objectives" }],
    },
  ],
  challenges: [
    {
      id: "08-mitigation-match",
      type: "match",
      prompt: "Match each failure to the mitigation that targets it.",
      pairs: [
        { left: "A dependency hangs and requests pile up behind it", right: "A timeout on every call" },
        { left: "A dependency keeps failing, and every call still waits on it", right: "A circuit breaker" },
        { left: "Every client retries at the same instant after a blip", right: "Backoff with jitter" },
        { left: "One slow integration takes every worker thread", right: "Bulkheads: a separate pool per dependency" },
        { left: "One tenant's script floods the API", right: "A per-tenant rate limit" },
        { left: "An availability zone goes dark", right: "Multi-AZ with automatic failover" },
        { left: "Someone runs `DELETE` without a `WHERE`", right: "Point-in-time recovery" },
      ],
      explain: "Each failure has a cheap, specific defense. In an interview, name the failure first, then the mitigation and what it costs.",
    },
    {
      id: "08-backoff-cloze",
      type: "cloze",
      prompt: "Complete the sentence.",
      text: "After a timeout, the client waits up to 100 ms, then up to 200, 400 and 800, picking each wait at random below that cap. That's exponential {{1}} with jitter.",
      blanks: [{ answers: ["backoff"] }],
      bank: ["backoff", "throttling", "fan-out", "sharding"],
      explain: "Doubling the wait gives a struggling server room to recover, and the random part spreads the retries out, so clients don't arrive in waves.",
    },
    {
      id: "08-retry-sort",
      type: "sort",
      prompt: "After a timeout, which operations can be retried as they are?",
      buckets: ["Safe to retry as is", "Needs an idempotency key or dedupe"],
      items: [
        { text: "`GET /v1/orders/o_81`", bucket: 0 },
        { text: "`PUT /v1/users/u_7/avatar` with the full image key", bucket: 0 },
        { text: "`DELETE /v1/sessions/s_19`", bucket: 0 },
        { text: "`UPDATE orders SET status = 'shipped' WHERE id = 81`", bucket: 0 },
        { text: "Charging a card at the payment provider", bucket: 1 },
        { text: "`POST /v1/orders`", bucket: 1 },
        { text: "Sending a welcome email", bucket: 1 },
        { text: "`UPDATE posts SET likes = likes + 1 WHERE id = 5`", bucket: 1 },
      ],
      explain: "Setting a value or deleting a thing leaves the same state however often it runs. Creating, charging, sending and incrementing happen again on every retry.",
    },
    {
      id: "08-token-bucket-quiz",
      type: "quiz",
      prompt: "A token bucket has a capacity of 10 and refills 1 token per second. A client is idle for a minute, then sends 15 requests at once. What happens?",
      options: [
        "10 succeed and 5 get `429`; after that about one per second gets through",
        "All 15 succeed, since a minute of idle time earned 60 tokens",
        "1 succeeds and 14 get `429`, since the rate is one per second",
        "All 15 get `429` until the current minute ends",
      ],
      answer: 0,
      explain: "The bucket never holds more than its capacity, so the burst is capped at 10. After that, requests pass at the refill rate.",
    },
    {
      id: "08-rpo-quiz",
      type: "quiz",
      prompt: "Your RPO is 5 minutes. What does that promise?",
      options: [
        "After a disaster, you lose at most the last 5 minutes of data",
        "The service is back within 5 minutes of an outage",
        "Alerts fire within 5 minutes of the first error",
        "Replicas never lag the primary by more than 5 minutes",
      ],
      answer: 0,
      explain: "RPO bounds data loss and RTO bounds downtime. A 5-minute RPO means changes must leave the primary, by archiving or replicating the WAL, at least that often.",
    },
    {
      id: "08-replica-backup-tf",
      type: "multi",
      style: "truefalse",
      prompt: "A read replica protects you from an accidental `DELETE FROM orders` without a `WHERE`.",
      options: ["True", "False"],
      answers: [1],
      explain: "The replica replays the `DELETE` within milliseconds. Only backups with point-in-time recovery bring the rows back.",
    },
    {
      id: "08-outbox-multi",
      type: "multi",
      prompt: "An order update and an `outbox` insert commit in one transaction, and a relay publishes the outbox rows. What does this guarantee?",
      options: [
        "If the order update commits, its event is eventually published",
        "If the transaction rolls back, no event is published",
        "Each event is delivered to consumers exactly once",
        "Consumers no longer need to deduplicate",
        "The event is published before the HTTP response is sent",
      ],
      answers: [0, 1],
      explain: "The outbox ties the event to the commit: no lost events and no events for rolled-back writes. The relay can still publish twice, so delivery is at least once and consumers dedupe on `event_id`.",
    },
    {
      id: "08-outbox-order",
      type: "order",
      prompt: "Put the life of an `order.paid` event in order.",
      steps: [
        "In one transaction, set the order to `paid` and insert an `order.paid` row into `outbox`",
        "Commit",
        "The relay reads the unpublished outbox rows",
        "The relay publishes them to the broker",
        "The relay marks those rows published",
        "The consumer records the `event_id` and applies the effect in one transaction, skipping duplicates",
      ],
      explain: "The event row commits with the order, so it exists exactly when the order changed. Marking rows published after publishing means a crash can publish twice, and the consumer's dedupe absorbs that.",
    },
    {
      id: "08-flash-retry-after",
      type: "flashcard",
      prompt: "Response header that tells a throttled client how long to wait",
      back: "`Retry-After`",
    },
    {
      id: "08-flash-rto",
      type: "flashcard",
      prompt: "The objective for how long you can afford to be down",
      back: "RTO",
    },
    {
      id: "08-flash-outbox",
      type: "flashcard",
      prompt: "Pattern that writes an event row in the same transaction as the change it describes",
      back: "Transactional outbox",
    },
    {
      id: "08-payment-written",
      type: "written",
      prompt: "Your API calls a payment provider and the call times out. What does your API do, and how do you avoid charging twice?",
      seconds: 240,
      model: `A timeout means "unknown", not "failed": the provider may already have charged the card.

Before the call, I insert a \`payments\` row (\`pending\`) and send its id to the provider as the idempotency key. On a timeout I retry the same request with the same key, with backoff and jitter, at most twice and within the request's deadline. The provider returns the original result instead of charging again.

If the outcome is still unknown, I neither charge again nor report a failure. The payment stays \`pending\`, and the API returns \`202\` with the order in \`payment_pending\`; the client shows "processing" and polls. A reconciliation job asks the provider about that key, and the provider's webhook, HMAC-verified and deduped by event id, settles it as \`succeeded\` or \`failed\`.

The client's own \`Idempotency-Key\` on \`POST /v1/orders\` makes a double-click or a retry replay our response instead of starting a second payment. A circuit breaker fails fast if the provider keeps timing out.`,
      keyPoints: [
        "A timeout is an unknown outcome: the charge may have happened",
        "Send the provider an idempotency key tied to our payment record, and retry with the same key, bounded, with backoff and jitter",
        "Keep the payment pending and reconcile through the provider's status API or webhook instead of charging again",
        "Return a clear pending state (such as 202) to the client; our own Idempotency-Key makes the client's retries safe",
      ],
      explain: "The interviewer is checking that you treat a timeout as unknown, and that one key travels with every retry, from the client through to the provider.",
    },
  ],
};

export default level;
