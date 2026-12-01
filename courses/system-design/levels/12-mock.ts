import type { Level } from "questie/authoring";

// Objectives: run a 45-minute design round end to end (requirements and numbers first, an endpoint per core
// requirement, the simplest design that meets the numbers, deep dives by risk, a wrap-up that walks the list),
// then review a graded mock row by row.

const TIMELINE = `flowchart LR
  R["0–5 Requirements and numbers"] --> A["5–13 Entities and API"] --> D["13–28 Simplest design"] --> X["28–38 Deep dives"] --> W["38–43 Walk the list"]
  W -.->|every requirement covered?| R`;

const REVIEW_LOOP = `flowchart LR
  M[Mock] --> G["Grade, row by row"]
  G --> W[Weakest row]
  W --> R[Redo it on the same problem]
  R --> L[One line in the misses list]
  L -->|read before the next mock| M`;

const NOTIFICATIONS = `### Assumptions and scale
All figures are ballparks.

| Question | Assumption |
|---|---|
| Core features | Send to a user id with a template, on a channel or the "best channel"; preferences, opt-outs and quiet hours; scheduled send-at; status and delivery log |
| Callers | ~50 internal teams' services; end users only touch their preferences |
| Recipients | 10M users with email, phone, push tokens and preferences |
| Writes | 50M notifications/day ≈ 580/s average, ~2k/s daily peak; campaign bursts of ~10k/s for a few minutes (5M users) |
| Channel mix | ~60% push, ~35% email, ~5% SMS (SMS costs money) |
| Reads | Status and log lookups ~200/s; preferences read on every send, cached |
| Size | Log row ~400 B with indexes (template id and params, not the rendered body) → ~20 GB/day |
| Retention | Log 90 days ≈ 1.8 TB; with monthly partitions, 90–120 days sit on disk (≤ 2.4 TB) |
| Consistency | \`202\` means stored durably; at-least-once to providers; status lags by seconds |
| Regions | One region; providers are external |
| Tenancy, auth | Caller = client_id from a service token (OAuth client credentials); it scopes templates and categories |
| Out of scope | Audience segmentation (callers pass user ids), template editor UI, in-app inbox, open and click analytics, multi-region |

### Functional requirements
Core:
1. **Send** to a user_id with a template and params on \`email\`, \`sms\`, \`push\` or \`auto\` (best channel); single or batch.
2. **Preferences**: opt-outs per category and channel, quiet hours in the user's time zone, per-user rate limits; enforced on every send.
3. **Schedule**: send_at up to 30 days ahead; cancel before it goes out.
4. **Status and delivery log** per notification and per user, 90 days.

Out of scope: segmentation, inbox, analytics, template editor.

### Non-functional requirements
- Send API p99 < 100 ms: it validates, writes and enqueues; it never calls a provider.
- Transactional messages (OTP, password reset) reach the provider in p99 < 5 s, even during a campaign.
- A 5M-user campaign drains in ~30 min.
- Availability 99.95% (≈ 4.4 h/yr) for the send API.
- No accepted notification is lost; at-least-once with dedupe, never exactly-once.
- An opt-out applies within 1 min.

### Data model
One Postgres.

| Table | Key columns | Keys and indexes |
|---|---|---|
| \`template\` | id, client_id, name, channel, locale, version, category, subject, body | UNIQUE (name, channel, locale, version) |
| \`contact\`, \`device\` | user_id, email, phone, timezone, quiet hours / user_id, platform, push_token | PK user_id / index (user_id); synced from the account service |
| \`preference\` | user_id, category, channel, enabled | PK (user_id, category, channel) |
| \`notification\` | id, client_id, user_id, template_id, params, category, priority, channel, status, send_at, created_at, sent_at, delivered_at, provider_msg_id, attempts, error | Partitioned by month on created_at; PK (id, created_at); index (user_id, created_at DESC); partial index (send_at) WHERE status = 'scheduled' |
| \`idempotency\` | client_id, key, request_hash, notification_id, created_at | PK (client_id, key); kept 24 h |

- Dedupe invariant: one notification per (client_id, key). It needs its own unpartitioned table, because a unique constraint on a partitioned table must include the partition key. An hourly job deletes keys older than 24 h.
- Status only moves forward: \`UPDATE … SET status = 'sent' WHERE id = $1 AND status = 'queued'\`.

### API
Service token → client_id, never from the body. Errors are problem details (RFC 9457).

| Endpoint | Request | Response and errors |
|---|---|---|
| \`POST /v1/notifications\` | \`Idempotency-Key\`; user_id, template, params, channel, category, send_at? | \`202\` {id, status: queued, scheduled or suppressed} + \`Location\`; \`400\`; \`403\` template not allowed; \`404\` unknown template; \`422\` key reused with another body; \`429\` caller quota |
| \`POST /v1/notifications/batch\` | template, channel, category, ≤ 1,000 items {user_id, params, idempotency_key} | \`202\` with {id, status} per item |
| \`POST /v1/notifications/{id}/cancel\` | none | \`200\`; \`409\` already sent |
| \`GET /v1/notifications/{id}\` | none | \`200\` {status, channel, attempts, sent_at, delivered_at, error}; \`404\` |
| \`GET /v1/users/{id}/notifications\` | \`cursor\`, \`limit\` ≤ 100 | \`200\` {items, next_cursor}; keyset on (created_at, id) |
| \`GET\`, \`PUT /v1/users/{id}/preferences\` | categories × channels, quiet_hours {start, end, tz} | \`200\`; \`PUT\` replaces, so a retry is safe |

- Replaying a key returns the original response; a duplicate in flight waits for it.
- \`suppressed\` (opted out or rate-limited) is a \`202\` with a reason, not an error: the caller can't fix it.
- Preference endpoints also take the user's own token (ids must match); emails carry a signed one-click unsubscribe link.

### High-level design
Components: stateless API, Postgres with a standby, queues per channel and priority (\`push.tx\`, \`push.bulk\`, …), channel workers, a scheduler, a receipt handler, Redis for per-user rate-limit counters, two providers each for email and SMS (APNs and FCM for push).

1. The API inserts the idempotency row and the notification (\`queued\`) in one transaction, then publishes the id to its queue. A sweeper republishes rows still \`queued\` after 2 min (1 h for bulk lanes).
2. A worker loads the notification, contact and preferences (cached 60 s). Opted out → \`suppressed\`. Quiet hours and not urgent → \`scheduled\` for the end of quiet hours. Over the per-user limit → \`suppressed\` or deferred.
3. It renders the template, calls the provider with a 5 s timeout and records \`sent\` with the provider's message id. Status writes are batched every ~100 ms.
4. Timeout, \`5xx\` or \`429\` → re-enqueue with exponential backoff and jitter, up to 6 attempts or the message's TTL (10 min for an OTP). Permanent errors (bad number, unregistered token) → \`failed\`, and the address or token is marked invalid.
5. Providers post receipts to \`/internal/receipts/{provider}\`; we verify the signature and set \`delivered_at\` or \`bounced\`.
6. The scheduler polls \`… WHERE status = 'scheduled' AND send_at <= now() LIMIT 1000 FOR UPDATE SKIP LOCKED\`, flips rows to \`queued\` and publishes them. Two instances run safely.

### Deep dives
- **Bursts and priority.** A campaign posts 5M recipients through the batch endpoint at ~10k/s: 1,000-row inserts, ~10 statements/s. The bulk queues absorb it and drain at a capped ~3k/s (≈ 28 min), inside provider rate limits. Transactional traffic has its own queues and workers, so an OTP never waits behind a campaign. Workers scale on queue depth.

- **Write budget on one Postgres.** ~4 row writes per notification (idempotency key, insert, sent, receipt) plus the hourly delete of old keys: ~3k/s average, ~9k/s at the daily peak, batched so commits stay in the hundreds per second. Retention drops a month partition instead of deleting 50M rows a day.

- **Retries, failover, duplicates.** A circuit breaker per provider opens at > 20% errors over a minute and routes email and SMS to the second provider; push only retries. A worker that dies after the provider accepted but before it wrote \`sent\` causes a duplicate; we pass our id where providers support idempotency or collapse keys and accept the rare one.

- **Check order.** Mandatory category (security) → channel opt-out → quiet hours → rate limit (Redis \`INCR\` with a TTL: ≤ 3 marketing pushes/day, ≤ 1 SMS/min). If Redis is down, transactional sends fail open and marketing sends wait.

### Not yet
| Addition | Add it when |
|---|---|
| Log in its own database or a wide-column store | Log writes sustained past ~10k rows/s, or years of retention (tens of TB) |
| Read replica | Status and log reads reach thousands/s and compete with writes |
| Kafka | Several consumers (analytics, inbox) need the stream; the queue only distributes work |
| Multi-region | An SLO above 99.95% or residency rules |
| Open and click tracking | Product asks; feed it from the log |`;

const TIME_BILLING = `### Assumptions and scale
All figures are ballparks.

| Question | Assumption |
|---|---|
| Core features | Time entries and timers with a rate snapshot; invoices drafted from unbilled entries; draft → sent → paid or void; payments through a provider with webhooks; audit trail |
| Tenants, users | SaaS: 20k firms, 300k users (largest firm ~2k), ~200k DAU on workdays |
| Writes | ~3M entries/day ≈ 35/s average, ~150/s on Friday afternoons; ~1M invoices/month, mostly in the first days |
| Reads | Timesheets and reports ~10× writes: ~350/s average, ~1.5k/s peak |
| Size | Entry ~300 B → ~1.1B rows/yr ≈ 330 GB/yr; one ~100 B invoice line per billed entry |
| Retention | 7 years for all billing data and audit (assumed legal minimum) → ~2.3 TB of entries |
| Consistency | Strong for billing: an entry on at most one live invoice, totals frozen once sent, each payment applied once |
| Money | Integer cents plus an ISO 4217 currency per client; one tax rate per client; no FX |
| Regions | One region; EU residency later |
| Tenancy, auth | firm_id and role from the session token; roles member, manager, billing admin |
| Out of scope | Payroll, expenses, budgets, approvals, credit notes, accounting export, dunning |

### Functional requirements
Core:
1. **Log time**: create, edit and delete entries (user, project, date, minutes, notes, billable), or run a timer; the rate is copied onto the entry.
2. **Draft an invoice** for a client and period from its unbilled billable entries; edit lines while it is a draft.
3. **Send or void**: draft → sent → paid or void. Lines and totals never change after send.
4. **Collect payment** on the provider's hosted page; its webhooks mark invoices paid.
5. **Audit**: who changed which entry or invoice, and when.

Out of scope: payroll, expenses, approvals, credit notes.

### Non-functional requirements
- An entry is billed at most once, enforced by the database.
- Money is exact: integer cents; a line is minutes × rate ÷ 60, rounded half up; tax on the subtotal.
- p99 < 200 ms for entry writes and timesheet reads; drafting 5k entries < 5 s.
- Availability 99.9% (≈ 8.8 h/yr); RPO < 1 min (streaming standby, point-in-time recovery).
- No query crosses firm_id.

### Data model
One Postgres. Every table carries firm_id and every index leads with it.

| Table | Key columns | Keys, constraints, indexes |
|---|---|---|
| \`client\`, \`project\` | id, firm_id, name, currency, tax_rate_bp / client_id, rate_cents | FK (firm_id, client_id) → client (firm_id, id), so nothing points into another firm |
| \`time_entry\` | id, firm_id, user_id, project_id, work_date, minutes, rate_cents, billable, notes, version | Partitioned by month on work_date; PK (id, work_date); CHECK minutes BETWEEN 1 AND 1440; index (firm_id, user_id, work_date), (firm_id, project_id, work_date) |
| \`timer\` | user_id, firm_id, project_id, started_at | PK user_id: one running timer per user |
| \`invoice\` | id, firm_id, client_id, number, status, currency, subtotal_cents, tax_cents, total_cents, due_date, sent_at | UNIQUE (firm_id, number); index (firm_id, status, due_date) |
| \`invoice_line\` | id, invoice_id, firm_id, time_entry_id, work_date, minutes, rate_cents, amount_cents, active | Unique index (time_entry_id) WHERE active; FK (time_entry_id, work_date) → time_entry |
| \`payment\`, \`provider_event\` | id, firm_id, invoice_id, provider_payment_id, amount_cents / event_id | UNIQUE (provider_payment_id) / PK event_id |
| \`audit_log\` | firm_id, actor_id, entity, entity_id, action, before, after, at | Append-only; partitioned by month; index (firm_id, entity, entity_id, at) |

- The core invariant is the partial unique index: at most one active line per entry. Voiding sets \`active = false\` on its lines in the same transaction, freeing the entries to bill again.
- \`invoice_line\` stays unpartitioned so the index covers every line; it carries work_date because keys on the partitioned \`time_entry\` must include the partition key.
- Row-level security on firm_id backs up the app's scoping.

### API
firm_id and role come from the token. Lists take \`cursor\` and \`limit\` ≤ 100. Errors are problem details (RFC 9457) with a code such as \`entry_billed\`.

| Endpoint | Request | Response and errors |
|---|---|---|
| \`POST /v1/time-entries\` | Idempotency-Key; project_id, work_date, minutes, notes, billable | \`201\` entry with rate_cents; \`404\` project not in firm; \`422\` bad minutes |
| \`PATCH\`, \`DELETE /v1/time-entries/{id}\` | \`If-Match\` version | \`200\` / \`204\`; \`409 entry_billed\`; \`412\` stale version |
| \`GET /v1/time-entries\` | user_id, from, to, cursor | \`200\` {items, next_cursor} |
| \`POST /v1/me/timer\`, \`…/stop\` | project_id / Idempotency-Key | \`201\` timer / the new entry; \`409\` one already running |
| \`POST /v1/invoices\` | Idempotency-Key; client_id, period_start, period_end | \`201\` draft with lines and totals; \`422\` nothing unbilled |
| \`PATCH /v1/invoices/{id}\` | remove lines, due_date, notes | \`200\`; \`409\` not a draft |
| \`POST /v1/invoices/{id}/send\` | Idempotency-Key | \`200\` {status: sent, number, pay_url}; \`409\` not a draft |
| \`POST /v1/invoices/{id}/void\` | reason | \`200\`; \`409\` already paid |
| \`POST /v1/webhooks/payments\` | signed provider event | \`200\`, also for duplicates; \`400\` bad signature |
| \`GET /v1/audit\` | entity, entity_id, cursor | \`200\` page |

- A retried POST with the same Idempotency-Key returns the first response.
- Members edit only their own entries; invoice endpoints need billing admin (\`403\`). Another firm's ids return \`404\`.

### High-level design
Components: one stateless API (time, invoicing and payments modules), Postgres primary and standby, a PDF and email worker fed by an outbox table, object storage for PDFs, the provider's hosted checkout.

1. **Log time**: resolve the rate (project-user override → project → user default); insert the entry and an audit row in one transaction.
2. **Draft**: in one transaction, \`SELECT … FOR UPDATE\` the client's billable entries in the period with no active line, insert the invoice and lines, compute totals.
3. **Send**: \`UPDATE invoice SET status = 'sent' … WHERE id = $1 AND status = 'draft'\`, take the next number, write an outbox job; the worker renders the PDF and emails it with a payment link.
4. **Pay**: one transaction per webhook: insert provider_event (a redelivery hits the PK: no-op), insert the payment, mark the invoice paid once payments cover the total.
5. **Void**: sent → void, lines inactive, audit row.

### Deep dives
- **Billed at most once.** App-level checks race; a unique index can't. Drafting locks its candidate entries, and an edit locks its entry and checks for an active line, so the two serialize. If two drafts still collide, one hits \`unique_violation\` and retries without those entries.

- **Money and immutability.** Rates are copied onto entries when logged, so a rate change never rewrites past work. Lines and totals freeze at send; a trigger rejects changes to a sent invoice's lines except \`active\` on void. A sent invoice is fixed by void and redraft.

- **Payments.** Webhooks arrive at least once and out of order: verify the signature, dedupe on the event id, check amount and currency, allow partial payments. Checkout uses the invoice id as the provider's idempotency key, so a double click can't charge twice. A nightly job reconciles with the provider in case a webhook never came.

- **Growth.** ~35 writes/s and ~330 GB/yr sit far inside one Postgres; monthly partitions keep hot months small and vacuum cheap.

### Not yet
| Addition | Add it when |
|---|---|
| Event sourcing or CQRS | No requirement needs it: the audit log and frozen invoices are the history |
| Shard by firm_id | Writes in the thousands/s (~100× today) or several TB hot; every key already leads with firm_id |
| Read replica for reports | Reports take a visible share of primary CPU |
| EU region | A customer needs data residency |`;

const TEAM_CHAT = `### Assumptions and scale
All figures are ballparks.

| Question | Assumption |
|---|---|
| Core features | Channels and DMs with real-time delivery; history with cursor pagination; unread counts; mention notifications |
| Users | 5M DAU in ~200k workspaces; ~3M concurrent connections at peak; largest channel 50k members |
| Writes | ~100M messages/day ≈ 1.2k/s average, ~4k/s peak; read markers ~200M/day ≈ 2.3k/s average, ~7k/s peak |
| Reads | History ~250M pages/day ≈ 3k/s average, ~10k/s peak; ~20 online recipients per message → ~24k socket pushes/s average, ~80k/s peak |
| Size | ~300 B per message with indexes → ~30 GB/day ≈ 11 TB/yr |
| Retention | Forever for now |
| Consistency | One order per channel that every member sees; an acked message is durable; a client may get an event twice and dedupes by id |
| Regions | One region; far users pay ~150 ms more |
| Tenancy, auth | Workspace = tenant; user from the session token; membership checked on every channel call |
| Out of scope | Search, threads, reactions, files, calls, bots, edits; presence is only online or offline |

### Functional requirements
Core:
1. **Send** a message to a channel or DM; online members get it in real time.
2. **History**, newest first, with cursor pagination, and gap fill after a reconnect.
3. **Unread counts** per channel, cleared by a read marker.
4. **Mentions**: \`@user\` raises a mention count and notifies offline users by push or email.

Supporting: create channels and DMs, add and remove members. Out of scope: search, threads, files, calls, bots.

### Non-functional requirements
- Send to delivery p99 < 500 ms for online recipients; send ack p99 < 200 ms.
- History page p99 < 200 ms.
- Availability 99.95% (≈ 4.4 h/yr).
- No acked message lost: committed on the primary and a synchronous standby.
- A retried send never creates a second message.

### Data model
| Table | Key columns | Keys and indexes |
|---|---|---|
| \`channel\` | id, workspace_id, kind (public, private, dm), name, last_seq | PK id; a DM's id derives from workspace_id and its sorted user ids, so creating it twice returns the same channel |
| \`channel_member\` | channel_id, user_id, last_read_seq | PK (channel_id, user_id); index (user_id) |
| \`message\` | channel_id, seq, id, sender_id, client_msg_id, body, created_at, deleted_at | PK (channel_id, seq); UNIQUE (channel_id, client_msg_id) |
| \`mention\` | channel_id, user_id, seq | PK (channel_id, user_id, seq) |

Users, workspaces and the shard map live in a small directory database.

- **Order**: \`UPDATE channel SET last_seq = last_seq + 1 … RETURNING last_seq\` inside the send transaction. The row lock serializes sends per channel at ~1 ms each: hundreds per second per channel.
- **Idempotency**: UNIQUE (channel_id, client_msg_id).
- **Unread** = last_seq − last_read_seq; unread mentions = mention rows past last_read_seq. No per-recipient counters.

- **Partitioning is justified here.** About 3 row writes per message (seq bump, insert, sender's marker) plus read markers is ~6k writes/s on average and ~20k/s at peak, and storage grows 11 TB in the first year. Both are past one primary. Shard by hash(channel_id) into 256 logical shards on 8 Postgres primaries, each with a synchronous standby: ~2.5k writes/s and ~1.4 TB/yr per primary. A channel's rows sit on one shard, so send, history and membership checks are single-shard. The sidebar (my channels with unread counts) queries the 8 shards in parallel once at app start; WebSocket events keep it current. Time partitions inside a shard wait until retention or tiering needs them. Below ~1k messages/s at peak and ~2 TB, one Postgres would do.

### API
Bearer token → user_id. A private channel you aren't in returns \`404\`. Errors are problem details (RFC 9457).

| Endpoint | Request | Response and errors |
|---|---|---|
| \`POST /v1/channels/{id}/messages\` | client_msg_id (UUID), text ≤ 4,000 chars | \`201\` {id, seq, created_at}; a retry with the same client_msg_id returns the original; \`403\` not a member; \`422\` too long; \`429\` |
| \`GET /v1/channels/{id}/messages\` | \`before_seq\` or \`after_seq\`, \`limit\` ≤ 100 | \`200\` {messages, next_cursor}; \`after_seq\` fills gaps |
| \`POST /v1/channels/{id}/read\` | seq | \`204\`; the marker only moves forward (\`GREATEST\`) |
| \`GET /v1/me/channels\` | workspace_id | \`200\` channels with unread and mention counts |
| \`POST /v1/channels\`, \`POST /v1/dms\` | name, kind, members / user_ids | \`201\`; an existing DM returns \`200\` |
| \`PUT\`, \`DELETE /v1/channels/{id}/members/{user_id}\` | none | \`204\`; \`403\` without rights |
| \`GET /v1/ws\` | token; WebSocket upgrade | \`101\`; events \`message.created\` {channel_id, seq, …}, \`read.updated\`, \`mention\` |

### High-level design
Components: stateless API, WebSocket gateways (~50k connections each → ~60 nodes), Redis pub/sub (sharded, 3 nodes), 8 Postgres shards and a directory database, the existing notification service.

1. The client posts with a client_msg_id. The API checks membership and routes to the channel's shard.
2. One transaction: bump last_seq, insert the message, insert mention rows, move the sender's marker. A duplicate client_msg_id rolls back (seq bump included) and returns the original. Commit, then \`201\`.
3. Publish {channel_id, seq, message} to the Redis topic \`ch:{channel_id}\`.
4. Each gateway subscribed to that topic (it holds a member's socket) pushes the event.
5. Mentioned users with no live socket go to the notification service.

On connect, the gateway checks the token, loads the user's channels and subscribes to their topics; the client sends its last seq per open channel and backfills with \`after_seq\`.

### Deep dives
- **Order and gaps.** Redis pub/sub is fire-and-forget, and two publishes can arrive out of order. Clients render by seq, wait briefly on a gap, then fetch \`after_seq\`. Postgres is the source of truth; pub/sub only makes it fast.

- **Fan-out.** ~80k pushes/s at peak over 60 gateways is ~1.3k/s each. A message to a 50k-member channel with ~20k online is one publish, ~60 gateways, ~350 sockets each; \`@channel\` there needs admin rights. After a deploy, clients reconnect with jitter so 50k sockets don't return at once.

- **Idempotent sends.** Mobile clients retry on flaky networks; the unique key turns a retry into a read of the original, and the rollback keeps seq free of holes.

- **Read markers.** They are most of the writes, so clients send them at most every few seconds per channel and only when they move forward.

### Not yet
| Addition | Add it when |
|---|---|
| Wide-column store for messages | ~10× growth (100+ TB), when adding Postgres shards costs more than running a new store |
| Kafka | Search indexing, analytics or compliance export need the message stream |
| Search engine | Search becomes a requirement |
| Old messages in object storage | Hot storage per primary passes ~3 TB |
| Cache of each hot channel's newest page | History reads past ~10k/s on a shard |
| Multi-region | Far users' latency or residency rules |`;

const NEWS_FEED = `### Assumptions and scale
All figures are ballparks.

| Question | Assumption |
|---|---|
| Core features | Follow and unfollow; post text with an optional photo; reverse-chronological home feed with cursor pagination |
| Users | 200M registered, 100M DAU; 200 followers on average; ~100k accounts above 10k followers, a few above 10M |
| Reads | ~1B feed pages/day ≈ 12k/s average, ~35k/s peak; 20 posts a page → ~700k post lookups/s at peak |
| Writes | ~10M posts/day ≈ 120/s average, ~350/s peak, ~30% with a photo; follows ~1k/s |
| Size | Post ~1 KB → ~10 GB/day ≈ 3.6 TB/yr. Follow edges 200M × 200 = 40B, stored twice ≈ 5 TB. Photos ~500 KB plus a 20 KB thumbnail ≈ 1.5 TB/day in object storage |
| Retention | Posts and photos until deleted |
| Consistency | Eventual: a post reaches followers' feeds within seconds; its author sees it at once |
| Regions | One region for writes; photos through a CDN worldwide |
| Tenancy, auth | Consumer app, no tenants; user from the bearer token; every account is public |
| Out of scope | Ranking, likes and comments, ads, search, notifications, private accounts, video |

### Functional requirements
Core:
1. **Follow** and unfollow users.
2. **Post** text with an optional photo, uploaded straight to object storage.
3. **Home feed**: posts from accounts I follow, newest first, with cursor pagination.

Supporting: a user's own posts (profile). Out of scope: ranking, likes, comments, ads, search.

### Non-functional requirements
- Feed read p99 < 200 ms server time at ~35k/s.
- A new post is in followers' feeds within 5 s (p99); its author sees it immediately.
- Post create p99 < 300 ms, photo upload excluded.
- Availability 99.95% for reads; a missing feed list is rebuilt, not an error.
- Posts and follows are durable; feed lists are a cache.

### Data model
| Store | Key and columns | Notes |
|---|---|---|
| Postgres \`post\` | author_id, id, text, photo_key, created_at, deleted_at | PK (author_id, id); id is a 64-bit time-ordered id that embeds the author's logical shard |
| Postgres \`following\` | follower_id, followee_id, created_at | PK (follower_id, followee_id); sharded by follower_id |
| Postgres \`followers\` | followee_id, follower_id | PK (followee_id, follower_id); sharded by followee_id; used for fan-out |
| Redis \`feed:{user_id}\` | list of the newest ~500 post ids | LPUSHX, then LTRIM |
| Redis \`recent:{author_id}\` | the author's newest ~100 post ids | celebrity pulls and rebuilds |
| Redis \`post:{id}\` | post body | cache, TTL 1 day |
| Object storage | \`photos/{post_id}/{size}.jpg\` | served by the CDN |

- **Partitioning is justified here.** ~3.6 TB/yr of posts plus ~5 TB of follow edges outgrow one node within a year, so Postgres is sharded by user id (author_id for posts; follower_id and followee_id for the two follow tables): 4,096 logical shards on 16 primaries with replicas. Writes are small (~350 posts/s); size and cache misses drive it. The post id carries its shard, so a list of ids is hydrated without a lookup table.

- **Redis memory is the binding number.** 500 ids at ~10 B each ≈ 5 KB per user. Lists exist only for users active in the last 7 days (~120M) → ~600 GB: ~30 primaries of 32 GB with headroom, each with a replica. Ops are light by comparison (~105k/s at peak over 30 nodes). The post cache is small (a few days of posts ≈ 30 GB) but busy: ~700k reads/s at peak takes ~10 nodes.

### API
Bearer token → user_id. Errors are problem details (RFC 9457).

| Endpoint | Request | Response and errors |
|---|---|---|
| \`POST /v1/media\` | content_type, size_bytes | \`201\` {media_id, upload_url} (presigned PUT, 10 min); \`422\` declared size over 10 MB |
| \`POST /v1/posts\` | Idempotency-Key; text ≤ 2,000 chars, media_id? | \`201\` {id, created_at} + \`Location\`; \`422\` invalid or media not uploaded; \`429\` posting limit |
| \`DELETE /v1/posts/{id}\` | none | \`204\`; \`403\` not the author |
| \`GET /v1/feed\` | \`cursor\`, \`limit\` ≤ 50 | \`200\` {items: [{post, author}], next_cursor} |
| \`PUT\`, \`DELETE /v1/me/following/{user_id}\` | none | \`204\`; idempotent by method; \`404\` unknown user |
| \`GET /v1/users/{id}/posts\` | cursor | \`200\` page |

- The cursor is the last post id. Ids are time-ordered, so "older than" is a range on id.
- A retried \`POST /v1/posts\` with the same key returns the first \`201\`.

### High-level design
Components: stateless API, Postgres shards, a Redis cluster for feeds and recent lists, a post cache, a fan-out queue and workers, object storage and CDN, a thumbnail worker.

Post:
1. The client gets a presigned URL and uploads the photo to object storage.
2. \`POST /v1/posts\` inserts the post and an outbox row on the author's shard, pushes the id onto \`recent:{author}\`, returns \`201\`.
3. A relay publishes \`post.created\`. A fan-out worker pages through \`followers\` 1,000 at a time and pipelines LPUSHX + LTRIM 0 499 per follower; LPUSHX skips anyone without a list.
4. Authors above 10k followers are skipped: their posts are pulled at read time.

Read:
1. LRANGE \`feed:{me}\` from the cursor.
2. For each followed celebrity (a cached list, usually a handful), read \`recent:{celebrity}\`.
3. Merge by id, take 20, hydrate with a multi-get on the post cache; misses go to the shards, batched per shard. Drop deleted posts and authors I no longer follow.
4. No list (the user was away): rebuild it from followees' newest posts, then serve.

### Deep dives
- **Hybrid fan-out.** Push only: 10M posts × 200 followers = 2B list writes/day ≈ 23k/s, ~70k/s at peak. Fine, but one 10M-follower post is 10M writes in a burst and minutes of lag. Pull only: every feed read merges ~200 followees' lists, ~7M Redis reads/s at peak. So push for normal authors and pull for the ~100k above 10k followers; a reader follows few of them, so the merge is a handful of short lists.

- **Feeds are a cache.** Postgres holds posts and follows. A lost Redis node means rebuilding lists from \`following\` and the \`recent:\` lists, not losing data. Deletes and unfollows are filtered at hydration instead of scrubbing millions of lists.

- **Hot posts.** A celebrity post read by millions sits in the post cache and its photo on the CDN; its shard barely notices.

### Not yet
| Addition | Add it when |
|---|---|
| Ranking service | Product wants a ranked feed; it reorders the same candidates |
| Kafka | Search, notifications or analytics need the post stream; one queue does fan-out today |
| Graph database | Not for this: follow lookups are key lookups |
| Feeds persisted in a wide-column store | Rebuild load after a Redis failure turns into an outage |
| Multi-region reads | Far users' latency is worth the cost |`;

const RATE_LIMITER = `### Assumptions and scale
All figures are ballparks.

| Question | Assumption |
|---|---|
| Core features | Per-API-key limits by plan: a token bucket (e.g. 100 req/s with a burst of 200) plus a daily quota; \`429\` with \`Retry-After\` and RateLimit headers; an admin API to set limits and read usage |
| Keys and plans | ~200k active keys. Free 10/s, burst 20, 10k/day; Pro 100/s, burst 200, 1M/day; Enterprise custom. Quotas reset at 00:00 UTC |
| Traffic | ~40 gateway nodes; ~70k req/s average, ~200k req/s peak; one limit check per request |
| Latency | The check adds < 2 ms p99 |
| Accuracy | Briefly a few % over the limit is fine; blocking a client that is under its limit is not |
| Size | Config 200k keys × ~100 B ≈ 20 MB; counters live in Redis; one usage row per key per day ≈ 20 MB/day, kept 13 months |
| Consistency | One limit per key across all gateways; config changes apply within 30 s |
| Regions | One region |
| Tenancy, auth | Gateways authenticate the API key; the admin API takes an operator token, or the account owner's token for their own keys |
| Out of scope | Per-IP and DDoS protection (CDN/WAF), billing-grade metering, per-endpoint weights, multi-region limits, dashboards |

### Functional requirements
Core:
1. **Enforce** each key's rate (token bucket: rate and burst) and daily quota, from its plan or a per-key override.
2. **Respond** to a limited request with \`429\`, \`Retry-After\` and RateLimit headers; send the headers on every response.
3. **Admin API**: set a key's limits and read its usage.

Out of scope: per-IP protection, billing, multi-region.

### Non-functional requirements
- < 2 ms p99 added latency at ~200k checks/s.
- The limiter never takes the API down: on Redis trouble it fails open (see deep dives).
- No database write per request.
- Limit changes apply within 30 s.
- Within a few % of the limit across 40 gateways.

### Data model
| Store | Key and fields | Notes |
|---|---|---|
| Postgres \`plan\` | id, rate_per_s, burst, daily_quota | |
| Postgres \`api_key\` | id, account_id, key_hash, plan_id, status | UNIQUE (key_hash) |
| Postgres \`key_limit\` | key_id, rate_per_s, burst, daily_quota, updated_at, updated_by | PK key_id; index (updated_at) for the gateway refresh |
| Postgres \`usage_daily\` | key_id, day, allowed, limited | PK (key_id, day) |
| Redis \`rl:{key_id}\` | hash {tokens, ts} | bucket, TTL 60 s |
| Redis \`q:{key_id}:{yyyymmdd}\` | counter | daily quota, TTL 48 h |

Both Redis keys share the hash tag \`{key_id}\`, so they sit in one cluster slot and one script can touch both.

### API
| Endpoint | Request | Response and errors |
|---|---|---|
| Any proxied call | API key | Limit, remaining and reset headers: the IETF draft's \`RateLimit\` and \`RateLimit-Policy\` fields, or the common \`X-RateLimit-*\` trio |
| Over the limit | API key | \`429 Too Many Requests\` (RFC 6585), \`Retry-After\` in seconds (RFC 9110), problem details (RFC 9457) naming the limit; never forwarded |
| \`PUT /v1/keys/{id}/limits\` | rate_per_s, burst, daily_quota | \`200\` effective limits and effective_at; \`422\` e.g. burst < rate; \`403\`; \`404\` |
| \`DELETE /v1/keys/{id}/limits\` | none | \`204\`; back to plan defaults |
| \`GET /v1/keys/{id}/usage\` | from, to (≤ 90 days) | \`200\` {today: {used, quota, resets_at}, days: [{day, allowed, limited}]} |

- \`PUT\` replaces the override, so a retry is safe without an idempotency key.
- An owner's token reads only its own keys; another account's key returns \`404\`.
- \`Retry-After\` is the time until a token refills (usually 1 s), or until the quota resets.

### High-level design
Components: 40 gateways with a limiter middleware and an in-memory config cache, a Redis cluster (10 primaries with replicas), Postgres for config and daily usage, an admin API, a usage job.

1. The gateway hashes the API key and finds it in its cache (miss → Postgres, cached 60 s).
2. It reads the key's limits from memory. Every 10 s it fetches \`key_limit\` rows changed since its last refresh; \`DELETE\` leaves a tombstone row, so removals show up too.
3. It runs one Lua script by EVALSHA: read tokens and ts, refill (now − ts) × rate up to burst using Redis \`TIME\`, take a token if one is left, \`INCR\` the daily counter and deny if it passed the quota. It returns allowed, remaining and reset.
4. Allowed → forward with headers. Denied → \`429\` at the edge.
5. Every 5 min the usage job upserts the day's counters into \`usage_daily\` in batches; today's live figure comes from Redis.

### Deep dives
- **Why a token bucket.** It maps directly onto "100/s with a burst of 200", stores two numbers per key and refills smoothly. A fixed window lets 2× the limit through at a window edge; a sliding log stores an entry per request (200k/s).

- **Atomic across 40 gateways.** A read-then-write from each gateway would race; the script runs atomically inside Redis in one round trip. Redis \`TIME\` avoids gateway clock skew. Load: ~200k scripts/s at peak. A script costs a few simple ops, so one node runs ~25k–30k scripts/s; 10 primaries run at ~20k/s each, with headroom.

- **Latency.** One in-region round trip (~0.5 ms) plus ~50 µs of script ≈ 1 ms p99 on pooled connections. The client timeout is 3 ms.

- **Fail open or closed.** On a Redis timeout or a down shard, the gateway fails open: it enforces a local bucket of limit ÷ 40 per key and alerts; daily quotas pause. Failing closed would turn a limiter outage into a full API outage. Failing open risks a short overrun the backends are sized for. A failover can lose a few hundred ms of counts; acceptable for limits.

### Not yet
| Addition | Add it when |
|---|---|
| Local token leasing (gateways take tokens in batches) | Redis CPU past ~60% or ~1M req/s |
| Per-region buckets with a split limit | Gateways in a second region |
| Per-endpoint cost weights | Expensive endpoints need their own budget; the script already takes a cost |
| Billing-grade metering | Usage gets invoiced; build it from access logs |
| A usage row per request | Never: ~200k writes/s nobody reads |`;

const TICKETING = `### Assumptions and scale
All figures are ballparks.

| Question | Assumption |
|---|---|
| Core features | Browse events and seat availability; hold seats 10 min during checkout; pay and issue tickets; a waiting room for big on-sales |
| Users | ~1M visitors/day normally. A big on-sale: 100k buyers in the first minutes for 20k seats, sold out in ~5–10 min |
| Reads | Normal: a few hundred req/s. On-sale: 100k buyers refreshing a seat map every ~5 s ≈ 20k req/s for one event; queue polls ~10k/s |
| Writes | Normal: ~200k tickets/day. On-sale unmetered: tens of thousands of hold attempts in seconds; metered: a few hundred holds/s |
| Size | ~5k events on sale × 20k seats ≈ 100M \`event_seat\` rows ≈ 20 GB; orders and tickets ~100 GB/yr |
| Retention | Orders and tickets 7 years |
| Consistency | Strong for seats: never sold twice. Seat maps may be ~2 s stale; holding a stale seat gets a clean \`409\` |
| Regions | One region; static pages and seat layouts on a CDN |
| Tenancy, auth | Buyers sign in (bearer token); ≤ 8 tickets per buyer per event; organizer tools out of scope |
| Out of scope | Resale, dynamic pricing, general admission, transfers, refunds beyond automatic ones, advanced bot detection |

### Functional requirements
Core:
1. **Browse** events and see seat availability per section.
2. **Hold** chosen seats for 10 minutes during checkout.
3. **Pay**, then issue tickets (QR codes in the app and by email).
4. **Waiting room**: in a big on-sale, admit buyers to checkout in arrival order at a set rate.

Out of scope: resale, dynamic pricing, GA, transfers.

### Non-functional requirements
- A seat is never sold twice.
- Seat map p99 < 200 ms at ~20k req/s for one event; hold p99 < 300 ms.
- A buyer is charged at most once per order.
- Availability 99.95% during on-sales; they are scheduled, so we scale up beforehand.
- Fair: admission roughly in arrival order, with the position shown.

### Data model
One Postgres primary with a standby.

| Table | Key columns | Keys, constraints, indexes |
|---|---|---|
| \`event\` | id, venue_id, starts_at, on_sale_at, status | index (starts_at) |
| \`event_seat\` | event_id, seat_id, section, price_cents, status (available, held, sold), hold_id, held_until, order_id | PK (event_id, seat_id); partial index (held_until) WHERE status = 'held' |
| \`hold\` | id, event_id, user_id, expires_at, status (active, released, converted) | index (event_id, user_id) |
| \`orders\` | id, hold_id, user_id, total_cents, currency, status (pending, paid, refunded), payment_intent_id | UNIQUE (hold_id); UNIQUE (payment_intent_id) |
| \`ticket\` | id, order_id, event_id, seat_id, barcode | UNIQUE (event_id, seat_id) |

The invariant is one statement. Hold:
\`UPDATE event_seat SET status = 'held', hold_id = $1, held_until = now() + interval '10 minutes' WHERE event_id = $2 AND seat_id = ANY($3) AND (status = 'available' OR (status = 'held' AND held_until < now())) RETURNING seat_id\`

Fewer rows than seats asked → roll back, \`409\` with the taken seats. UNIQUE (event_id, seat_id) on \`ticket\` is the backstop.

### API
Bearer token → user_id. During an on-sale, holds and checkout also need the waiting room's admission token. Errors are problem details (RFC 9457).

| Endpoint | Request | Response and errors |
|---|---|---|
| \`GET /v1/events\` | city, from, cursor | \`200\` page; CDN-cached 60 s |
| \`GET /v1/events/{id}/seats\` | section | \`200\` {seats: [{id, status, price_cents}], as_of}; \`Cache-Control: max-age=2\` |
| \`POST /v1/events/{id}/queue\` | none | \`201\` {position}; joining again returns \`200\` with the same position |
| \`GET /v1/events/{id}/queue/me\` | none | \`200\` {position, admitted, admission_token?} |
| \`POST /v1/events/{id}/holds\` | Idempotency-Key; seat_ids (≤ 8) | \`201\` {hold_id, expires_at}; \`409\` {taken_seat_ids}; \`403\` not admitted; \`422\` too many seats |
| \`DELETE /v1/holds/{id}\` | none | \`204\`; seats released |
| \`POST /v1/holds/{id}/checkout\` | Idempotency-Key | \`201\` {order_id, payment_client_secret}; \`409\` hold expired |
| \`POST /v1/webhooks/payments\` | signed provider event | \`200\`, also for duplicates |
| \`GET /v1/orders/{id}\` | none | \`200\` {status, tickets} |

A retried hold or checkout with the same key returns the first response.

### High-level design
Components: CDN, stateless API, waiting room (Redis sorted set and an admission controller), Redis seat-map cache, Postgres, payment provider, ticket worker (QR codes, email), sweeper.

1. Before the on-sale, buyers wait on a static CDN page. At on-sale, \`POST /queue\` adds them to the sorted set \`q:{event}\`: those already waiting get a random order, later arrivals queue by arrival time.
2. The admission controller admits ~200 buyers/s while seats remain, with signed admission tokens valid 15 min. Buyers poll their position every ~10 s (\`ZRANK\`).
3. An admitted buyer loads the seat map. The API rebuilds it at most once per 2 s per event (single flight) from Postgres into Redis: 20k req/s become ~1 query/s.
4. Hold: the conditional UPDATE → \`201\` or \`409\`.
5. Checkout: create the order (pending) and a payment intent with the order id as the provider's idempotency key; held_until moves 10 min out to cover the payment.
6. Payment webhook, one transaction: dedupe the event, \`UPDATE event_seat SET status = 'sold', order_id = $1 WHERE hold_id = $2 AND status = 'held'\`, insert tickets, mark the order paid, write an outbox job for the ticket worker.
7. Every 30 s the sweeper sets seats whose held_until lapsed back to available.

### Deep dives
- **Never twice.** Under READ COMMITTED, two holds on one seat queue on its row lock; the second re-checks the WHERE against the new row version and gets 0 rows. No distributed lock: the row is the lock. Overlapping multi-seat holds can deadlock; Postgres aborts one and the API retries once.

- **Holds and late payments.** The WHERE treats a lapsed hold as free, so a seat frees the moment its hold lapses, before the sweeper runs. Checkout extends the hold for the payment window. If a payment still confirms after a seat was lost, the sold-update matches fewer rows than the order has seats: roll back, refund automatically, tell the buyer. Rare and visible, unlike a double sale.

- **The spike.** Unmetered, 100k buyers press "hold" in the same seconds: tens of thousands of lock waits on 20k rows and an exhausted connection pool. The waiting room turns that into ~200 admissions/s: a few hundred holds/s and ~50 orders/s, easy for one primary. Seat maps come from the cache, and the stateless tiers scale out before the on-sale.

### Not yet
| Addition | Add it when |
|---|---|
| Shard by event | Concurrent on-sales push sustained writes past one primary (several thousand/s); the waiting room keeps that far off |
| Seat locks in Redis | Never as the source of truth; the conditional UPDATE is |
| Kafka or event sourcing | No requirement needs them |
| Bot defense beyond tokens and per-account limits | Abuse shows up in sales |
| Best-available seat picking | Product asks |`;

const JOB_SCHEDULER = `### Assumptions and scale
All figures are ballparks.

| Question | Assumption |
|---|---|
| Core features | Cron (with time zone) and one-off run-at jobs with HTTP callback targets; at-least-once runs with retries, backoff and timeouts; run history; pause, resume and cancel |
| Callers | ~200 internal teams' services |
| Jobs | ~1M: ~80% cron, ~20% one-off |
| Runs | ~15M/day ≈ 170/s average; ~800/s in the first minute of each hour, when cron schedules line up |
| Callbacks | ~2 s average; timeout default 30 s, max 15 min → ~340 calls in flight on average, ~1.6k at the top of the hour |
| Reads | Job and run-history API calls ~20/s; small next to the runs |
| Size | Job ~1 KB → ~1 GB; run ~300 B → ~4.5 GB/day |
| Retention | Run history 30 days ≈ 135 GB, daily partitions |
| Consistency | At-least-once: a run can execute twice, so targets dedupe on run_id; no exactly-once |
| Timing | Start within 5 s of the scheduled time (p99) |
| Regions | One region |
| Tenancy, auth | client_id from the service token scopes every job |
| Out of scope | Dependencies between jobs, running code or containers, sub-second precision, a UI |

### Functional requirements
Core:
1. **Create jobs**: a cron expression and IANA time zone, or a one-off run_at; HTTP target, payload, timeout, retry policy.
2. **Run** each due occurrence at least once: POST to the target with a run_id, retry with exponential backoff and jitter, enforce the timeout.
3. **History**: runs per job for 30 days, with attempts, status codes and durations.
4. **Control**: pause, resume and cancel a job; trigger a run now.

Out of scope: dependencies, code execution, UI.

### Non-functional requirements
- p99 start delay < 5 s, also at ~800 runs/s.
- No run lost when a dispatcher or worker crashes; duplicates possible and documented.
- Every component runs as 2+ instances; nothing is a single point of failure.
- Availability 99.9% (≈ 8.8 h/yr).
- One team's slow target can't delay other teams.

### Data model
One Postgres.

| Table | Key columns | Keys and indexes |
|---|---|---|
| \`job\` | id, client_id, name, cron, timezone, run_at, next_run_at, target_url, payload, timeout_s, max_attempts, misfire (run_once, skip), status (active, paused, canceled, done), version | UNIQUE (client_id, name); partial index (next_run_at) WHERE status = 'active' |
| \`run\` | id, job_id, client_id, scheduled_for, attempt, status (queued, running, succeeded, dead), next_attempt_at, lease_until, http_status, error, started_at, finished_at | Partitioned by day on scheduled_for; UNIQUE (job_id, scheduled_for); partial index (next_attempt_at) WHERE status = 'queued'; index (job_id, scheduled_for DESC) |

- \`run\` is the queue; there is no broker.
- UNIQUE (job_id, scheduled_for) allows one run per occurrence. It is legal on the partitioned table because it includes the partition key.
- next_run_at is stored in UTC, computed from the cron expression in the job's time zone.

### API
Service token → client_id; another client's job returns \`404\`. Errors are problem details (RFC 9457).

| Endpoint | Request | Response and errors |
|---|---|---|
| \`POST /v1/jobs\` | Idempotency-Key; name, schedule {cron, timezone} or {run_at}, target {url, headers}, payload, timeout_s, retry {max_attempts} | \`201\` {id, next_run_at}; \`422\` bad cron, zone or URL; \`409\` name taken |
| \`GET /v1/jobs\` | status, cursor, limit | \`200\` {items, next_cursor} |
| \`PATCH /v1/jobs/{id}\` | \`If-Match\`; schedule, target, payload | \`200\`; \`412\` stale version |
| \`POST /v1/jobs/{id}/pause\`, \`…/resume\` | none | \`200\` with the status; resume recomputes next_run_at from now |
| \`DELETE /v1/jobs/{id}\` | none | \`204\`; queued runs canceled, running ones finish |
| \`POST /v1/jobs/{id}/runs\` | Idempotency-Key | \`202\` {run_id}: run now |
| \`GET /v1/jobs/{id}/runs\` | status, cursor | \`200\` page, newest first |

Callback: \`POST {target}\` with \`Run-Id\`, \`Job-Id\`, \`Attempt\`, \`Scheduled-For\` and an HMAC signature header. \`2xx\` is success; \`408\`, \`429\`, \`5xx\` or a timeout is retried (honoring \`Retry-After\`); any other \`4xx\` is a permanent failure.

### High-level design
Components: stateless API, Postgres with a standby, 2+ dispatchers, N async-HTTP workers, an egress proxy that only reaches approved hosts.

Dispatch, in a loop on each dispatcher:
1. \`BEGIN; SELECT … FROM job WHERE status = 'active' AND next_run_at <= now() ORDER BY next_run_at LIMIT 100 FOR UPDATE SKIP LOCKED\`.
2. Per job: insert a \`run\` (queued, scheduled_for = next_run_at) and advance next_run_at to the next occurrence, or mark a one-off \`done\`. \`COMMIT\`.
3. 800 runs/s is 8 batches/s; dispatchers take disjoint batches.

Execute, on each worker:
1. Claim up to 20 runs picked by \`SELECT id FROM run WHERE status = 'queued' AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT 20 FOR UPDATE SKIP LOCKED\`; set them \`running\` with lease_until = now + timeout + 30 s.
2. Call the target outside any transaction, with the job's timeout.
3. Record \`succeeded\`; or \`queued\` again with next_attempt_at = now + base × 2^attempt ± jitter; or \`dead\` after max_attempts.
4. A reaper requeues \`running\` rows whose lease_until passed: the worker died.

### Deep dives
- **SKIP LOCKED instead of coordination.** Locked rows are skipped, not waited on, so any number of dispatchers share the table. Inserting the run and advancing next_run_at in one transaction means a crash does both or neither: no lost or doubled occurrence. ZooKeeper or leader election would solve a problem we don't have.

- **At-least-once.** A worker can die after the target did the work but before we recorded it; the lease expires and the run executes again. So targets get a stable run_id and dedupe on it. Exactly-once over HTTP isn't possible, and the contract says so.

- **Time.** Cron runs in an IANA zone. On spring-forward, a skipped 02:30 runs at 03:00; on fall-back, a repeated 01:30 runs once. After an outage, misfires follow the job's policy: run once, or skip to the next occurrence. Jobs that don't need the exact minute can opt into up to 60 s of jitter, which flattens the top-of-hour peak.

- **Load.** ~4 row writes per run (insert, advance, claim, result): ~700/s average, ~3k/s at the hourly peak, batched. Old partitions are dropped daily. Each worker caps in-flight calls per client, so one slow target can't take every slot.

### Not yet
| Addition | Add it when |
|---|---|
| A broker (SQS, RabbitMQ) between dispatch and workers | Claims sustained past several thousand runs/s, or non-HTTP targets |
| Shard jobs by client_id | ~10× today: 1.7k+ runs/s sustained, or a job table in the TBs |
| Kafka, ZooKeeper, leader election | Not at this scale; SKIP LOCKED covers it |
| Workflows with dependencies | Teams ask for DAGs |`;

const WEBHOOKS = `### Assumptions and scale
All figures are ballparks.

| Question | Assumption |
|---|---|
| Core features | Tenants register endpoints with event filters; HMAC-signed POSTs; retries with exponential backoff for up to 3 days; delivery logs and manual redelivery; auto-disable of failing endpoints |
| Tenants | 10k tenants, ~30k endpoints (≤ 10 each) |
| Events | ~50M/day ≈ 600/s average, ~2k/s peak, from the main app |
| Deliveries | ~1.2 matching endpoints per event → ~60M/day ≈ 700/s average, ~2.4k/s peak; ~5% need a retry |
| Endpoints | p50 ~300 ms; 10 s timeout; some are down for hours and build a backlog |
| Reads | Delivery logs and endpoint settings ~20/s; writes dominate |
| Size | Event ~1 KB, delivery ~200 B, attempt ~300 B → ~80 GB/day |
| Retention | 30 days in daily partitions ≈ 2.4 TB |
| Consistency | An event is sent if and only if its business transaction commits; at-least-once delivery; no ordering guarantee |
| Regions | One region; fixed egress IPs customers can allowlist |
| Tenancy, auth | Tenant from the API token on every management call |
| Out of scope | Ordered delivery, payload transformation, a schema versioning UI, inbound webhooks |

### Functional requirements
Core:
1. **Endpoints**: register a URL with event-type filters and a signing secret; rotate the secret; enable or disable.
2. **Deliver** each matching event as a signed POST; retry failures with exponential backoff for up to 3 days.
3. **Logs and redelivery**: attempts per delivery (status code, latency, response snippet); redeliver by hand.
4. **Auto-disable** an endpoint that has failed for 3 days, and email the tenant.

Out of scope: ordering, transformations, inbound webhooks.

### Non-functional requirements
- First attempt p99 < 10 s after the business commit, for healthy endpoints.
- One slow or dead endpoint never delays other tenants.
- No event lost after commit; duplicates possible, so each event has a stable id.
- Signatures consumers can verify and that can't be replayed later.
- Logs kept 30 days.

### Data model
| Table | Key columns | Keys and indexes |
|---|---|---|
| \`outbox\` (main app DB) | id, tenant_id, type, payload, created_at | Written in the business transaction |
| \`endpoint\` | id, tenant_id, url, event_types, secret_enc, prev_secret_enc, status, max_in_flight, failing_since | index (tenant_id) |
| \`event\` | id, tenant_id, type, payload, created_at | Partitioned by day; PK (id, created_at) |
| \`delivery\` | id, event_id, endpoint_id, tenant_id, status (pending, succeeded, failed, dead), attempts, next_attempt_at, last_status, created_at | Partitioned by day; index (endpoint_id, created_at DESC); partial index (next_attempt_at) WHERE status = 'failed' |
| \`attempt\` | delivery_id, n, at, status_code, duration_ms, error, response_snippet (≤ 1 KB) | Partitioned by day; index (delivery_id) |

- Secrets are encrypted at rest; after a rotation the old one stays valid for 24 h.
- Retention is a daily \`DROP\` of the oldest partition.

### API
Tenant from the API token; another tenant's ids return \`404\`. Lists take \`cursor\` and \`limit\`. Errors are problem details (RFC 9457).

| Endpoint | Request | Response and errors |
|---|---|---|
| \`POST /v1/webhook-endpoints\` | Idempotency-Key; url (https), event_types | \`201\` {id, secret, shown once}; \`422\` not https or a private address |
| \`PATCH /v1/webhook-endpoints/{id}\` | url, event_types, status | \`200\`; re-enabling clears failing_since |
| \`POST /v1/webhook-endpoints/{id}/rotate-secret\` | none | \`200\` {secret, previous_valid_until} |
| \`DELETE /v1/webhook-endpoints/{id}\` | none | \`204\` |
| \`GET /v1/webhook-endpoints/{id}/deliveries\` | status, event_type, cursor | \`200\` {items, next_cursor} |
| \`GET /v1/deliveries/{id}\` | none | \`200\` with every attempt |
| \`POST /v1/deliveries/{id}/redeliver\` | Idempotency-Key | \`202\`; \`409\` endpoint disabled; \`404\` older than 30 days |

Outgoing: \`POST {url}\` with \`Webhook-Id\` (the event id, the same on every retry), \`Webhook-Timestamp\` and \`Webhook-Signature: v1=\` HMAC-SHA256 of \`id.timestamp.body\` with the endpoint's secret. Consumers reject timestamps older than 5 min. A \`2xx\` within 10 s is success; anything else is retried.

### High-level design
Components: main app with an outbox table, a relay, a queue (SQS-style), async-HTTP delivery workers, a retry poller, Postgres for webhooks, Redis for per-endpoint in-flight counts, an egress proxy with fixed IPs that blocks private ranges.

1. The business transaction writes its outbox row; nothing is sent from inside it.
2. The relay reads the outbox in batches of 500 (\`FOR UPDATE SKIP LOCKED\`), matches endpoints (cached per tenant), inserts \`event\` and \`delivery\` rows in one batch, publishes the delivery ids, then deletes the outbox rows. A crash in between republishes: a duplicate, never a loss.
3. A worker takes a delivery id and asks Redis for a slot on that endpoint (10 in flight by default; each slot expires after 30 s, so a dead worker can't leak one). No slot: the message goes back with a 5 s delay, not counted as an attempt.
4. It signs, POSTs with a 10 s timeout, records the attempt, and marks the delivery \`succeeded\`, or \`failed\` with next_attempt_at = now + min(1 min × 2^n, 6 h) ± jitter: about 20 attempts in 3 days.
5. The retry poller (\`… WHERE status = 'failed' AND next_attempt_at <= now() … FOR UPDATE SKIP LOCKED\`) sets due deliveries back to \`pending\` in the same transaction and enqueues them after commit; an hourly sweep re-enqueues anything stuck in \`pending\`. Long waits live in Postgres, not in the queue.
6. Hourly, endpoints whose failing_since is older than 3 days are disabled, their pending deliveries marked \`dead\`, and the tenant emailed. Any success clears failing_since.

### Deep dives
- **Outbox, not dual writes.** Publishing from the request handler can send an event for a rolled-back transaction, or lose one if the process dies after commit. The outbox commits with the data and the relay gives at-least-once. Consumers dedupe on \`Webhook-Id\`.

- **Isolation.** At peak, ~2.4k deliveries/s × ~0.5 s ≈ 1.2k requests in flight: async I/O on a few instances. The slot cap stops a slow customer (10 s timeouts) from filling them, and a failing endpoint's deliveries wait in Postgres on backoff instead of cycling through the queue.

- **Ordering trade-off.** Parallel attempts and retries reorder events. We promise no order; payloads carry \`created_at\`, and consumers fetch current state when order matters. Opt-in FIFO per endpoint would mean one delivery in flight, and a single failing event would block everything behind it for up to 3 days.

- **Write budget.** ~5 row writes per event (event, delivery, attempt, status): ~3k/s average, ~10k/s at peak, in multi-row batches, so commits stay around a hundred per second. 2.4 TB for 30 days fits one node.

### Not yet
| Addition | Add it when |
|---|---|
| Kafka | Other consumers (analytics, connectors) need the event stream, or ~20k events/s |
| Shard the webhook database by tenant | Writes past what batching absorbs (~10k rows/s sustained) or logs beyond a few TB |
| Payloads in object storage | Average payload past ~100 KB |
| Ordered delivery per endpoint | A tenant needs it enough to accept head-of-line blocking |
| Multi-region egress | Customers need regional delivery or IPs |`;

const level: Level = {
  id: "12-mock",
  order: 12,
  title: "Mock interviews",
  boss: true,
  theory: [
    {
      title: "On the day",
      tip: "Write the list first, design second, and walk the list last.",
      blocks: [
        {
          kind: "md",
          text: `Forty-five minutes go fast. Spend them in this order, and say each step out loud so the interviewer can score it.

| Minutes | Do | On the board |
|---|---|---|
| 0–5 | Ask, then write 3–5 core requirements, what's out of scope, and the numbers: users, peak reads and writes, data per year | A numbered list and four or five figures |
| 5–13 | Entities, then one endpoint per core requirement | Tables with keys; method, path, status codes |
| 13–28 | The simplest design that meets the numbers | One database and the boxes the requirements need |
| 28–38 | Deep dives, chosen by risk | The invariant, the bottleneck, the failure |
| 38–43 | Wrap-up: walk the requirements list | A tick next to each requirement |

That's about 43 minutes; the rest goes to introductions and your questions.

Phrases that work:
- "I'll assume 10M users and a 3× peak; tell me if that's wrong."
- "Out of scope: search and analytics. Tell me if you want them."
- "That's ~1,200 writes/s at peak. One Postgres handles this; I'd add a read replica when reads pass ~10k/s."
- "Requirement 2 is history, so \`GET /v1/channels/{id}/messages\` with a cursor."
- "The risk here is selling a seat twice, so I'll go deep on that first."
- "Walking the list: send, history, unreads, mentions, all covered. Next I'd add search, once it's a requirement."`,
        },
        { kind: "mermaid", src: TIMELINE, caption: "A 45-minute round, minute by minute" },
        {
          kind: "practice",
          challenge: {
            id: "12-p-phrases",
            type: "sort",
            prompt: "Sort what a candidate says by how it lands with the interviewer.",
            buckets: ["Earns points", "Costs points"],
            items: [
              { text: "\"I'll assume 5M DAU and a 3× peak; tell me if that's wrong.\"", bucket: 0 },
              { text: "\"Out of scope: search and analytics.\"", bucket: 0 },
              { text: "\"~35 writes/s, so one Postgres; I'd shard by tenant past several thousand writes/s.\"", bucket: 0 },
              { text: "\"`POST /v1/holds` returns `409` with the seats that were taken.\"", bucket: 0 },
              { text: "\"Let me start with the architecture and fill in requirements as we go.\"", bucket: 1 },
              { text: "\"We'll shard the orders table from day one, to be safe.\"", bucket: 1 },
              { text: "\"Kafka between every service, for decoupling.\"", bucket: 1 },
              { text: "\"The API is just CRUD; we can skip it.\"", bucket: 1 },
            ],
            explain: "Points come from requirements stated first, a number behind every component and a concrete API. Sharding, Kafka or a skipped API with no number or requirement behind it costs points.",
          },
        },
      ],
    },
    {
      title: "Review your mock",
      tip: "Fix one rubric row at a time, on the same problem.",
      blocks: [
        {
          kind: "md",
          text: `The score is the least useful part of a grade. Read it row by row.

| Rubric row | Ask yourself | Typical miss |
|---|---|---|
| Requirements | Did I state core requirements, out of scope and numbers before drawing? Did each one get designed? | A core requirement never designed |
| Data | Does each table and store serve a requirement? Is the invariant a constraint? | A shard or a second database with no number behind it |
| API | One endpoint per core requirement, with status codes, pagination, idempotency and auth? | No idempotency key on the write that gets retried |
| Architecture | Does each box earn its place? Is the main path a numbered flow? | A cache or queue nobody needed |
| Trade-offs | Did numbers drive the choices? Did I name what I'd add later, and when? | "It scales", with no number |

Then:
1. Find the weakest row.
2. Redo only that area on the same problem, 10 minutes, on a clean board. A new problem hides the same miss.
3. Write the miss as one line in your misses list, tagged with its row. Read the list before every mock.
4. Compare with the reference design's "Not yet" list. Anything you built that it defers needs a number to justify it. Anything it defers that you never mentioned is a trade-off you didn't name.`,
        },
        { kind: "mermaid", src: REVIEW_LOOP, caption: "One mock, one fix, one line in the list" },
      ],
    },
  ],
  challenges: [
    {
      id: "12-notifications",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design a notification service that other teams use to send email, SMS and push messages.",
      tip: "Ask how bursty sends are, and what a duplicate SMS costs.",
      model: NOTIFICATIONS,
      keyPoints: [
        "Core requirements: send to a user id with a template on a channel or best channel; preferences, opt-outs and quiet hours; scheduled send-at; status and delivery log",
        "Idempotency-Key on send, unique per caller, deduped before anything is enqueued",
        "Queues per channel and priority absorb ~10k/s campaign bursts and keep transactional sends fast",
        "Workers retry with backoff and jitter and fail over to a second provider; at-least-once, never exactly-once",
        "Per-user rate limits and quiet hours checked at send time, in the user's time zone",
        "Endpoints: POST /v1/notifications (202), batch send, GET status, per-user log with a cursor, PUT preferences",
        "Keeps one Postgres for preferences, templates and the log, partitioned by month with 90-day retention (~2 TB); no Cassandra",
      ],
      explain: "The queue earns its place through bursts and retries, and priority lanes keep OTPs fast during a campaign. Preferences, templates and a 90-day log fit one partitioned Postgres.",
    },
    {
      id: "12-time-billing",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design time tracking and invoicing for a professional-services firm.",
      tip: "Find the one thing money must never do twice.",
      model: TIME_BILLING,
      keyPoints: [
        "Core requirements: time entries and timers with a rate snapshot, invoices drafted from unbilled entries, draft → sent → paid or void, payments via provider webhooks, audit trail",
        "An entry is billed at most once: unique index on invoice_line.time_entry_id (active lines only, so voiding frees entries)",
        "Money in integer cents with a stated rounding rule; totals frozen once sent; corrections go through void",
        "Idempotent payments: verify the webhook signature, dedupe on the provider event id, unique provider payment id",
        "firm_id from the token on every row, index and query; another firm's ids return 404",
        "Endpoints: POST /v1/time-entries, POST /v1/invoices (draft), POST /v1/invoices/{id}/send and /void, payment webhook; 409 for billed entries or non-draft invoices; cursor pagination",
        "Keeps one Postgres: ~35 writes/s and ~330 GB/yr need monthly partitioning, not sharding or event sourcing",
      ],
      explain: "Billing correctness comes from constraints, not code paths: a partial unique index makes double billing impossible, and frozen totals keep sent invoices trustworthy. At ~35 writes/s, anything beyond one Postgres is cost without benefit.",
    },
    {
      id: "12-team-chat",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design team chat with channels and direct messages.",
      tip: "Count writes per message, then read markers, then storage per year.",
      model: TEAM_CHAT,
      keyPoints: [
        "Core requirements: real-time delivery in channels and DMs, history with cursor pagination, unread counts, mention notifications",
        "A per-channel seq assigned in the send transaction orders messages; client_msg_id with a unique constraint makes retried sends idempotent",
        "WebSocket gateways plus Redis pub/sub route new messages to online members; clients backfill gaps by seq from history",
        "Endpoints: POST /v1/channels/{id}/messages (201, idempotent), GET history with before/after seq, POST read marker, WebSocket events",
        "Unread = channel.last_seq − member.last_read_seq; no per-recipient counter writes",
        "Mentions stored per user and channel; offline users get push or email through the notification service",
        "Sharding is justified: ~20k writes/s at peak and ~11 TB/yr → Postgres sharded by channel_id; no Cassandra or Kafka yet",
      ],
      explain: "Here the numbers do justify sharding: ~20k writes/s at peak and 11 TB a year. Sharding by channel keeps every send and history read on one shard.",
    },
    {
      id: "12-news-feed",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design the home feed for a social app.",
      tip: "Do the fan-out math for one post by an account with 10M followers.",
      model: NEWS_FEED,
      keyPoints: [
        "Core requirements: follow and unfollow, post text with an optional photo uploaded to object storage via a presigned URL, reverse-chronological home feed with cursor pagination",
        "Hybrid fan-out: push post ids into per-user Redis lists (last ~500) for normal authors; pull posts of authors above ~10k followers at read time and merge",
        "Numbers drive it: ~12k feed reads/s average, ~35k/s peak; ~2B list writes/day; Redis memory (~600 GB) is the binding constraint",
        "Endpoints: POST /v1/posts (201, idempotent), GET /v1/feed with a cursor, PUT/DELETE to follow, presigned media upload",
        "Posts and follows in Postgres sharded by user id, justified by ~3.6 TB/yr of posts and ~40B follow edges; follows stored by follower and by followee",
        "Feed lists are a rebuildable cache over Postgres; a post cache and the CDN absorb hydration and photos",
        "Adds sharding, Redis feeds and a queue only because the numbers need them; no Kafka, graph database or ranking service",
      ],
      explain: "Fan-out on write makes reads cheap, but one post by a 10M-follower account would cost 10M writes, so those posts are pulled at read time. Redis memory, not request rate, sets the cluster size.",
    },
    {
      id: "12-rate-limiter",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design rate limiting for a public API.",
      tip: "Forty gateways share one limit per key. Where does the count live, and what if it goes away?",
      model: RATE_LIMITER,
      keyPoints: [
        "Core requirements: per-key rate (token bucket, e.g. 100 req/s with a burst of 200) and daily quota by plan; 429 with Retry-After and RateLimit headers; admin API to set limits and read usage",
        "Token bucket and daily counter in Redis, updated by one atomic Lua script per request keyed by API key (a hash tag keeps both keys in one slot); Redis TIME, not gateway clocks",
        "Sized from the numbers: ~200k scripts/s at peak over ~10 Redis primaries; one in-region round trip keeps the check under 2 ms p99",
        "Fails open with a local per-gateway limit (limit ÷ 40) when Redis is unavailable, and explains why not fail closed",
        "Limits config in Postgres, cached in the gateways and refreshed every few seconds",
        "Endpoints: PUT /v1/keys/{id}/limits (200, 422, 404) and GET /v1/keys/{id}/usage, scoped to the key's account",
        "No database write per request: usage is flushed in aggregate, and Postgres only holds config and daily totals",
      ],
      explain: "The hard part is one shared count across 40 gateways within 2 ms, and an atomic script in Redis does it in one round trip. A database write per request would cost ~200k writes/s for data nobody reads.",
    },
    {
      id: "12-ticketing",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design ticket sales for concerts.",
      tip: "Two buyers click the same seat in the same millisecond. What decides who gets it?",
      model: TICKETING,
      keyPoints: [
        "Core requirements: browse events and seat availability, hold seats for 10 minutes, pay and issue tickets, a waiting room for high-demand on-sales",
        "A seat is sold at most once: conditional UPDATE … WHERE status = 'available' OR the hold expired; UNIQUE (event_id, seat_id) on tickets as a backstop",
        "Holds carry an expiry that the UPDATE checks inline, plus a sweeper; a payment that lands after the hold was lost is refunded",
        "Idempotent checkout and payment: Idempotency-Key on holds and checkout, the order id as the provider's idempotency key, webhook dedupe",
        "Endpoints: GET seat map (cached ~2 s), POST holds (201 or 409), POST checkout, payment webhook, queue position",
        "A virtual waiting room meters admissions (~200/s), so hold writes stay in the hundreds per second",
        "Keeps one Postgres primary with no distributed locks or sharding; seat maps cached with a short TTL",
      ],
      explain: "The row is the lock: a conditional UPDATE makes a double sale impossible without distributed locks. The waiting room turns a 100k-buyer spike into a write rate one primary handles.",
    },
    {
      id: "12-job-scheduler",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design a service that runs scheduled and one-off background jobs for other teams.",
      tip: "Two dispatchers wake up at 09:00:00. Which one runs the job, and how do you know it ran once?",
      model: JOB_SCHEDULER,
      keyPoints: [
        "Core requirements: cron (with time zone) and one-off jobs with HTTP targets; at-least-once execution with retries, backoff and timeouts; run history; pause, resume and cancel",
        "Dispatcher: SELECT … WHERE next_run_at <= now() ORDER BY next_run_at LIMIT 100 FOR UPDATE SKIP LOCKED, inserting the run and advancing next_run_at in the same transaction",
        "Several dispatchers and workers run at once thanks to SKIP LOCKED; no leader election",
        "Workers claim runs with a lease, a reaper requeues expired leases, and targets get a run_id to dedupe",
        "Endpoints: POST /v1/jobs (201, idempotent), pause and resume, DELETE to cancel, GET runs with a cursor; callback status codes decide retry or permanent failure",
        "Numbers: ~170 runs/s average, ~800/s at the top of the hour → ~3k row writes/s at peak; runs partitioned by day with 30-day retention",
        "Postgres plus workers is enough: the run table is the queue; no ZooKeeper, Kafka or separate broker",
      ],
      explain: "FOR UPDATE SKIP LOCKED lets many dispatchers share one table without a leader, and doing the insert and the advance in one transaction means no occurrence is lost or doubled. At-least-once plus a run_id is the honest contract.",
    },
    {
      id: "12-webhooks",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design webhook delivery for a SaaS platform.",
      tip: "One customer's endpoint takes 10 s to answer. What happens to everyone else's deliveries?",
      model: WEBHOOKS,
      keyPoints: [
        "Core requirements: endpoint registration with event filters and secrets; HMAC-signed POSTs with exponential-backoff retries for up to 3 days; delivery logs and manual redelivery; auto-disable of failing endpoints",
        "Transactional outbox in the main app → relay → queue → delivery workers; at-least-once, with a stable event id for consumer dedupe",
        "Per-endpoint concurrency limit and a 10 s timeout, so one slow customer can't stall others; backoff waits in Postgres (next_attempt_at), not in the queue",
        "Signature: HMAC-SHA256 over id, timestamp and body; consumers reject stale timestamps; rotation keeps the old secret valid briefly",
        "Endpoints: POST/PATCH/DELETE /v1/webhook-endpoints, GET deliveries with a cursor, POST redeliver (202)",
        "No ordering guarantee, with the trade-off stated: FIFO per endpoint means head-of-line blocking",
        "One Postgres for endpoints and logs, partitioned by day with 30-day retention (~2.4 TB); no Kafka at ~2k events/s",
      ],
      explain: "The outbox makes events match commits, and per-endpoint limits stop one slow customer from stalling the rest. Retries that last days belong in Postgres with next_attempt_at, not in a queue's delay.",
    },
    { id: "12-card-first", type: "flashcard", prompt: "What goes on the board before any boxes?", back: "Requirements and numbers" },
    { id: "12-card-endpoint", type: "flashcard", prompt: "What does each core requirement need in the API?", back: "Its own endpoint" },
    { id: "12-card-earn", type: "flashcard", prompt: "What must justify every shard, cache or queue?", back: "A number or a requirement" },
    { id: "12-card-wrap", type: "flashcard", prompt: "What does the wrap-up walk through?", back: "The requirements list" },
  ],
};

export default level;
