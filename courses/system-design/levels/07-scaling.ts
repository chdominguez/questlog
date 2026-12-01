import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";

// Objectives: climb the scaling ladder only as far as the numbers demand; handle replica lag; choose a shard key; enforce invariants with constraints and locks; pick strong or eventual consistency per feature.

const LAG = `sequenceDiagram
  participant U as Ana
  participant A as App
  participant P as Primary
  participant R as Replica
  U->>A: PATCH /v1/me, new display name
  A->>P: UPDATE users SET name = ...
  P-->>A: committed at LSN 0/3A2F10
  A-->>U: 200
  U->>A: GET /v1/me, 20 ms later
  A->>R: SELECT name FROM users ...
  R-->>A: the old name, replay is behind
  P--)R: WAL arrives 80 ms after the commit`;

const PARTITION = `CREATE TABLE audit_events (
  id         uuid        NOT NULL DEFAULT gen_random_uuid(),
  tenant_id  bigint      NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  action     text        NOT NULL,
  PRIMARY KEY (id, created_at)   -- must include the partition key
) PARTITION BY RANGE (created_at);

CREATE TABLE audit_events_2026_12 PARTITION OF audit_events
  FOR VALUES FROM ('2026-12-01 00:00+00') TO ('2027-01-01 00:00+00');

-- Retention: drop a whole month at once instead of a slow DELETE.
DROP TABLE audit_events_2026_06;`;

const CONSTRAINTS = `-- Fixed slots: one booking per resource per slot.
ALTER TABLE slot_bookings ADD UNIQUE (resource_id, slot_start);

-- Free-form times: no two confirmed bookings of a room overlap.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE room_bookings ADD EXCLUDE USING gist
  (room_id WITH =, during WITH &&) WHERE (status = 'confirmed');`;

const LOCKS = `-- Pessimistic: lock the existing row, check it, then change it.
BEGIN;
SELECT balance_cents FROM accounts WHERE id = $1 FOR UPDATE;
-- the app checks balance_cents >= $2
UPDATE accounts SET balance_cents = balance_cents - $2 WHERE id = $1;
COMMIT;

-- Atomic: check and change in one statement. 0 rows updated: someone holds it.
UPDATE seats SET held_by = $1 WHERE id = $2 AND held_by IS NULL;

-- Optimistic: save only if nobody saved since you read version 7.
UPDATE documents SET body = $1, version = version + 1
WHERE id = $2 AND version = 7;`;

const CATALOG_MODEL = `### Assumptions and scale
All numbers are ballparks.
- One online store's product catalog, read by the storefront (web and mobile) and by internal services. No tenants.
- Scope: a product page by slug; category browsing with filters, sorting and pagination; keyword search; merchandisers creating and editing products and prices, visible to shoppers within seconds.
- ~10M shoppers a day; each page view makes several catalog calls, and cart and checkout add more.
- 50,000 reads/s and 50 writes/s, both at peak. Read:write = 1,000:1.
- Read mix: 70% product pages, 25% category pages, 5% search.
- 2M products, ~3 variants each, ~2 KB per product. ~10 GB in Postgres with indexes: the working set fits in RAM.
- Images: ~5 per product × 500 KB ≈ 5 TB in object storage, served by a CDN, not part of the 50k/s.
- Retention: archived products stay for order history.
- Consistency: product and listing data may be seconds stale. The price charged must be current, so checkout reads it from the primary.
- One region with three availability zones; the CDN serves images worldwide. One currency, prices in integer cents.
- Out of scope: cart, checkout, inventory reservations, reviews, recommendations, personalization, multiple currencies.

### Functional requirements
Core:
1. Get a product page by slug: details, variants, prices, stock status, images.
2. Browse a category with filters (brand, price range), a sort (newest, price) and cursor pagination.
3. Search products by keyword.
4. Merchandisers create and edit products and prices; shoppers see changes within seconds.

Out of scope: the list above.

### Non-functional requirements
- 50,000 reads/s and 50 writes/s at peak, with 2× headroom.
- Read p95 < 100 ms server-side; cache hits < 10 ms.
- Freshness: edits visible within ~5 s; no cached copy older than its TTL (10 min for products, 60 s for listings and search).
- Availability 99.95% for reads (≈ 4.4 h of downtime a year), 99.9% for admin writes.
- Durability: RPO ≤ 1 min, RTO ≤ 15 min.

### Data model
| Table | Key columns | Constraints and indexes |
|---|---|---|
| \`products\` | \`id\`, \`slug\`, \`name\`, \`description\`, \`brand_id\`, \`category_id\`, \`status\`, \`min_price_cents\`, \`version\`, \`created_at\`, \`search\` (generated \`tsvector\`) | PK \`id\`; UNIQUE \`slug\`; partial indexes \`WHERE status = 'active'\` on \`(category_id, created_at DESC, id DESC)\` and \`(category_id, min_price_cents, id)\`; GIN on \`search\` |
| \`variants\` | \`id\`, \`product_id\`, \`sku\`, \`price_cents\`, \`stock_status\` | UNIQUE \`sku\`; \`CHECK (price_cents >= 0)\`; index \`(product_id)\` |
| \`product_images\` | \`product_id\`, \`position\`, \`object_key\` | PK \`(product_id, position)\` |
| \`categories\` | \`id\`, \`parent_id\`, \`slug\`, \`name\` | UNIQUE \`slug\` |

- Invariants: unique slug and SKU; prices are non-negative integer cents; \`min_price_cents\` changes in the same transaction as variant prices; \`version\` guards concurrent edits.

### API
Shoppers may be anonymous; reads are rate-limited per IP (\`429\` + \`Retry-After\`). Admin calls need a token with a \`catalog:write\` scope, and the user id comes from the token (\`401\`, \`403\`). Errors are RFC 9457 problem details.

| Requirement | Endpoint | Key fields | Status codes |
|---|---|---|---|
| Product page | \`GET /v1/products/{slug}\` | \`name\`, \`description\`, \`variants[]\` (\`sku\`, \`price_cents\`, \`stock_status\`), \`images[]\` (CDN URLs); \`ETag\` | \`200\`; \`304\` on \`If-None-Match\`; \`404\` |
| Browse | \`GET /v1/categories/{slug}/products?brand=&min_price=&max_price=&sort=&cursor=&limit=\` | \`items[]\`, \`next_cursor\`; \`limit\` ≤ 100 | \`200\`; \`400\` bad filter; \`404\` |
| Search | \`GET /v1/search?q=&page=&limit=\` | \`items[]\`; capped at 500 results, so a page number is fine | \`200\`; \`400\` empty \`q\` |
| Create | \`POST /v1/products\` with an \`Idempotency-Key\` header | product, variants, image keys | \`201\` + \`Location\`; \`409\` duplicate slug or SKU; \`422\` |
| Edit | \`PATCH /v1/products/{id}\` with \`If-Match: "v12"\` | changed fields, including variant prices | \`200\` + new \`ETag\`; \`412\` stale copy; \`422\` |
| Images | \`POST /v1/products/{id}/images\` | Out: a pre-signed PUT URL | \`201\` |

### High-level design
Components: a CDN for images; an L7 load balancer; ~35 stateless API servers across three zones (50k/s ÷ ~2,000/s per instance, plus headroom); Redis, a primary with a replica; a Postgres primary plus 2 async read replicas in the other zones, one of them the failover target; object storage.

Read path:
1. The API checks Redis (\`product:{slug}\`). A hit returns in ~1 ms.
2. On a miss, one request per key reads a replica while the others wait for it, then \`SET\` with a 10 min TTL ± 10% jitter.
3. Browsers load images from the CDN by content-hashed URLs with \`Cache-Control: public, max-age=31536000, immutable\`.

Write path:
1. \`PATCH\` runs \`UPDATE … WHERE id = :id AND version = :v\` on the primary; 0 rows → \`412\`.
2. After the commit: \`DEL product:{slug}\`, \`INCR catver:{category_id}\`, and a second \`DEL\` about 2 s later from an in-process timer (the TTL covers a lost one).
3. Checkout prices from the primary, so a stale cached price is never charged.

### Deep dives
1. Cache math

| Read | Share | req/s | Cached | Hit rate | To Postgres |
|---|---|---|---|---|---|
| Product page | 70% | 35,000 | Product JSON, TTL 10 min | 97% | 1,050 |
| Category page | 25% | 12,500 | First pages per category and sort, TTL 60 s | 90% | 1,250 |
| Search | 5% | 2,500 | Top queries, TTL 60 s | 60% | 1,000 |
| Total | 100% | 50,000 | | 93.4% | 3,300 |

- Redis: ~50,000 GETs + ~3,300 SETs ≈ 53,000 ops/s, against ~100k per node: one primary with a replica, about 2× headroom. All 2M products as JSON are ~4 GB, which fits one node's memory.
- Postgres: 3,300 reads/s would fit one server, but a third of them are full-text queries, CPU-heavy and poorly cached, and a cold cache multiplies misses. Two replicas split the load (~1,650/s each) and keep that headroom. The primary handles only the 50 writes/s.
- Without the cache, 50k/s would take many replicas. The read rate is what justifies the cache.
- Losing Redis: its replica is promoted, still warm. If the cache goes cold, per-key coalescing stops a stampede, search is shed first (\`503\` + \`Retry-After\`), and the top 100k products are pre-warmed from a replica.

2. Invalidation and freshness
- Delete, don't update: the next read refills from the database.
- The second \`DEL\` covers replica lag: a miss that read the old row from a lagging replica could put it back in the cache.
- Listing keys include a per-category version (\`cat:{id}:v{n}:{sort}:{cursor}\`), so one \`INCR\` retires every cached page of that category.
- TTLs are the backstop if both deletes are lost.

3. Listing and search
- Keyset cursors on \`(created_at, id)\` or \`(min_price_cents, id)\` match the partial indexes, so page 500 costs the same as page 1.
- Postgres full-text search: a weighted \`tsvector\` (name A, brand B, description C) with a GIN index and \`websearch_to_tsquery\`, run on the replicas.

### Not yet
| Addition | Trigger |
|---|---|
| Sharding | Writes in the thousands/s or data in the TBs; today 50 writes/s and ~10 GB |
| OpenSearch or Elasticsearch | Typo tolerance, synonyms or facet counts become requirements, or full-text p95 > 200 ms on the replicas |
| CDN caching of product JSON | API fleet cost matters, and 60 s of staleness is acceptable |
| A Redis cluster | > ~70k ops/s sustained |
| Multi-region | An NFR for regional failover, or < 100 ms latency on another continent |`;

const level: Level = {
  id: "07-scaling",
  order: 7,
  title: "Scaling data",
  theory: [
    {
      title: "The scaling ladder",
      tip: "Name the number that forces the next rung. If you can't, you don't need it yet.",
      blocks: [
        {
          kind: "md",
          text: `Climb one rung at a time, and only when a measured number says the current rung is full. Each rung costs more than the one before.

| Rung | Trigger | What it costs |
|---|---|---|
| 1. Fix queries and indexes | Slow query log, sequential scans in \`EXPLAIN ANALYZE\`, N+1 queries | An afternoon |
| 2. Bigger machine | CPU, RAM or IOPS saturated on a well-indexed database; the working set outgrows RAM | Money and a brief failover |
| 3. Cache | Repeated reads of the same hot keys dominate the load | Invalidation and staleness |
| 4. Read replicas | Reads still exceed one server, or reports compete with transactions | Replica lag |
| 5. Partition or shard | Writes beyond one primary (several thousand/s sustained) or data beyond one node (multi-TB) | Cross-shard queries, resharding, operations |
| 6. Specialized stores | An access pattern Postgres serves badly: relevance search, analytics scans | A second copy to keep in sync |

As ballparks, one Postgres primary on good hardware serves thousands to low tens of thousands of indexed reads per second and low thousands of writes per second, and holds a few TB routinely. Most interview problems stop by rung 4.`,
        },
      ],
    },
    {
      title: "Read replicas",
      tip: "Replicas multiply reads, not writes. Every write still lands on the primary.",
      blocks: [
        {
          kind: "md",
          text: "The primary streams its write-ahead log (WAL) to replicas, which replay it. Replication is asynchronous by default: the commit returns before the replicas have the change. Lag is usually milliseconds, and it can grow to seconds or minutes under heavy writes or long queries.",
        },
        { kind: "mermaid", src: LAG, caption: "Ana reads her own write from a replica that hasn't replayed it yet" },
        {
          kind: "md",
          text: `- **Read-your-writes.** Ana must see her own change. Route her reads to the primary for a few seconds after she writes (a \`last_write_at\` in her session). Or note the primary's WAL position after the commit (\`pg_current_wal_lsn()\`) and read from a replica only once its \`pg_last_wal_replay_lsn()\` has passed it.
- **Failover.** If the primary dies, a replica is promoted. With async replication, transactions not yet shipped are lost. A synchronous standby avoids that at the cost of slower commits.
- **No extra write capacity.** Every write still goes to the primary, and every replica replays all of them.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "07-p-failover",
            type: "multi",
            style: "truefalse",
            prompt: "Promoting an async replica after the primary crashes can lose transactions that were already committed.",
            options: ["True", "False"],
            answers: [0],
            explain: "A commit on the primary returns before async replicas receive it. Whatever hadn't shipped when the primary died is gone, which is why a synchronous standby exists.",
          },
        },
      ],
    },
    {
      title: "Partitioning",
      tip: "Partition inside one database before you shard across many.",
      blocks: [
        {
          kind: "md",
          text: "**Partition inside one database first.** Postgres declarative partitioning splits a big table into child tables on the same server. Time ranges are the common case: retention becomes dropping a partition instead of a huge `DELETE`, and queries with a time filter only touch the partitions they need.",
        },
        { kind: "code", lang: "sql", src: PARTITION, title: "Monthly partitions for retention", highlight: hl(PARTITION, "PARTITION BY RANGE", "DROP TABLE") },
        {
          kind: "md",
          text: `**Sharding** spreads rows across several database servers by a shard key. Pick the key most queries filter on: \`tenant_id\` in B2B SaaS keeps each tenant's joins and transactions on one shard, and \`user_id\` does the same in consumer apps.

- Hash or range: hash spreads keys evenly but sends range scans to every shard. Range keeps neighbors together but sends every new row to the newest range.
- Hot keys: one huge tenant can overload its shard; give it a shard of its own.
- Cross-shard work: queries without the shard key fan out to every shard, joins move into the app, transactions across shards need two-phase commit or sagas, and global uniqueness is no longer a simple constraint.
- Resharding a live system (copy, dual-write, verify, cut over) takes months. That's why it comes late.

**Consistent hashing** puts shards and keys on a hash ring, and each key belongs to the next shard clockwise. Adding a shard moves only about 1/N of the keys, where \`hash(key) % N\` would move almost all of them. Virtual nodes (many points per shard) even out the load. Many SQL setups get the same effect from a fixed set of logical shards, such as 1,024, mapped to servers by a lookup table.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "07-p-scatter",
            type: "quiz",
            prompt: "Orders are sharded by `hash(tenant_id)`. Which query has to ask every shard?",
            options: [
              "Yesterday's orders over $10,000, across all tenants",
              "Tenant 17's orders from last week",
              "Order `o_81` of tenant 17",
              "Tenant 17's order count by status",
            ],
            answer: 0,
            explain: "A query that includes the shard key goes to one shard. A query across tenants has no shard key, so it scatters to every shard and gathers the results: that's a job for a reporting store.",
          },
        },
      ],
      sources: [{ url: "https://www.postgresql.org/docs/current/ddl-partitioning.html", title: "PostgreSQL: Table partitioning" }],
    },
    {
      title: "Transactions and invariants",
      tip: "If two requests must never both succeed, make the database say no.",
      blocks: [
        {
          kind: "md",
          text: `ACID: a transaction is all or nothing (atomic), leaves constraints true (consistent), doesn't see other transactions' uncommitted work (isolated), and survives a crash once committed (durable).

Postgres defaults to **read committed**: each statement sees what was committed before it started. Two transactions can both check that room 4 is free at 10:00, both see nothing, and both insert. **Serializable** prevents that by aborting one with SQLSTATE \`40001\`, which the app must retry. Usually simpler: let the database enforce the invariant.`,
        },
        { kind: "code", lang: "sql", src: CONSTRAINTS, title: "Invariants as constraints", highlight: hl(CONSTRAINTS, "ADD UNIQUE", "WITH &&") },
        {
          kind: "md",
          text: "`tstzrange` bounds default to `[)`, so 10:00–11:00 and 11:00–12:00 don't overlap. The `WHERE (status = 'confirmed')` lets canceled rows stay without blocking the time. Map violations to HTTP: unique `23505` and exclusion `23P01` become `409 Conflict`.",
        },
        { kind: "code", lang: "sql", src: LOCKS, title: "Locks and conditional writes", highlight: hl(LOCKS, "FOR UPDATE", "held_by IS NULL", "version = 7") },
        {
          kind: "md",
          text: "`FOR UPDATE` locks rows that already exist. It can't stop two inserts of a row that isn't there yet: use a constraint for that, or lock a parent row such as the room.",
        },
        {
          kind: "practice",
          challenge: {
            id: "07-p-race",
            type: "quiz",
            prompt: "Two transactions at read committed each count bookings for room 4 at 10:00, get 0, and insert one. There is no constraint. What happens?",
            options: [
              "Both inserts commit: the room is double-booked",
              "The second insert waits for the first, then fails",
              "Postgres detects the conflict and aborts one of them",
              "The second count waits until the first transaction commits",
            ],
            answer: 0,
            explain: "Neither statement blocks the other: the counts read committed data, and the inserts touch different new rows. Without a constraint, a lock on an existing row or serializable isolation, both succeed.",
          },
        },
      ],
      sources: [
        { url: "https://www.postgresql.org/docs/current/ddl-constraints.html", title: "PostgreSQL: Constraints" },
        { url: "https://www.postgresql.org/docs/current/explicit-locking.html", title: "PostgreSQL: Explicit locking" },
        { url: "https://www.postgresql.org/docs/current/rangetypes.html", title: "PostgreSQL: Range types" },
      ],
    },
    {
      title: "Strong or eventual",
      tip: "Money, stock and slots are read and written on the primary. Everything else can wait a second.",
      blocks: [
        {
          kind: "md",
          text: `- **Strong**: every read sees the latest committed write. One Postgres primary gives you this for free.
- **Eventual**: copies converge once writes stop; until then a read may be stale. Replicas, caches, search indexes and CDNs are all eventual.
- **CAP**, in one sentence: during a network partition, a replicated system has to choose between consistency (refuse some requests) and availability (answer, possibly stale).

Choose per feature, not per system:

| Feature | Needs | Why |
|---|---|---|
| Payments, balances | Strong | Double spending |
| Inventory, seat holds | Strong | Overselling |
| Bookings | Strong | Double booking |
| Your own profile edit | Read-your-writes | You must see your change; others can lag |
| Feeds, like counts | Eventual | Seconds late is fine |
| Search index, analytics | Eventual | Seconds to hours late is fine |

Every cache, replica or second store you add moves some reads from strong to eventual. Say which reads, and why that's acceptable.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "07-ladder-order",
      type: "order",
      prompt: "A read-heavy app's database is struggling. Put the fixes in the order you'd try them.",
      steps: [
        "Fix slow queries and add the missing indexes",
        "Move to a bigger machine",
        "Cache hot, read-mostly data",
        "Add read replicas",
        "Partition or shard the data",
        "Add specialized stores for search or analytics",
      ],
      explain: "Each rung is cheaper and less risky than the next, and most systems stop by rung 4. Sharding comes late because it makes queries, transactions and operations harder for good.",
    },
    {
      id: "07-consistency-sort",
      type: "sort",
      prompt: "Which reads and writes need strong consistency?",
      buckets: ["Needs strong consistency", "Eventual is fine"],
      items: [
        { text: "Charging a card for an order", bucket: 0 },
        { text: "Decrementing stock for the last unit", bucket: 0 },
        { text: "Booking the 10:00 slot in room 4", bucket: 0 },
        { text: "Claiming a unique username at sign-up", bucket: 0 },
        { text: "The like count on a post", bucket: 1 },
        { text: "The home feed of people you follow", bucket: 1 },
        { text: "Product search results", bucket: 1 },
        { text: "The monthly revenue dashboard", bucket: 1 },
        { text: "The follower count on a profile", bucket: 1 },
      ],
      explain: "If a stale read can lose money, oversell or double-book, it goes to the primary under a constraint. Counts, feeds, search and reports can lag by seconds without harming anyone.",
    },
    {
      id: "07-ryw-quiz",
      type: "quiz",
      prompt: "Ana changes her display name, the page reloads, and she sees the old one. Reads go to an async replica. What's the cleanest fix?",
      options: [
        "Read Ana's own profile from the primary for a few seconds after she writes",
        "Make every replica synchronous",
        "Send all reads to the primary",
        "Lower the cache TTL to one second",
      ],
      answer: 0,
      explain: "Only the writer needs to see the change at once, so route only her reads to the primary for a short window. Synchronous replicas slow every write, and sending all reads to the primary throws the replicas away.",
    },
    {
      id: "07-replicas-quiz",
      type: "quiz",
      prompt: "Which problem do read replicas not solve?",
      options: [
        "Writes beyond what one primary can take",
        "Read traffic beyond one server",
        "Reports slowing down the app's queries",
        "No warm standby if the primary dies",
      ],
      answer: 0,
      explain: "Every write still lands on the primary and is replayed on each replica. Replicas help with reads, reporting and failover; more write capacity takes sharding, after the cheaper rungs.",
    },
    {
      id: "07-cap-tf",
      type: "multi",
      style: "truefalse",
      prompt: "CAP says a replicated system must always give up either consistency or availability.",
      options: ["True", "False"],
      answers: [1],
      explain: "The choice is forced only during a network partition. While the network is healthy, a system can be both consistent and available, and pays for consistency in latency.",
    },
    {
      id: "07-shardkey-multi",
      type: "multi",
      prompt: "A multi-tenant B2B app is outgrowing one primary. Which shard keys are good choices?",
      options: [
        "`tenant_id`, on every tenant-owned table",
        "`tenant_id` through a lookup table, so big tenants can get a shard of their own",
        "`created_at`, one shard per month",
        "A random UUID per row, for an even spread",
        "The tenant's country",
      ],
      answers: [0, 1],
      explain: "Nearly every query in a B2B app filters by tenant, so `tenant_id` keeps those queries and their transactions on one shard. Time sends all new writes to one shard, random ids scatter every tenant's queries, and country is badly skewed.",
    },
    {
      id: "07-for-update-cloze",
      type: "cloze",
      prompt: "Seat 42 already exists as a row. Fill in the lock so that a second session waits instead of also seeing the seat as free.",
      lang: "sql",
      text: `BEGIN;
SELECT held_by FROM seats WHERE id = 42 FOR {{1}};
-- held_by is NULL, so this session takes the seat
UPDATE seats SET held_by = 7 WHERE id = 42;
COMMIT;`,
      blanks: [{ answers: ["UPDATE"] }],
      bank: ["UPDATE", "SHARE", "KEY SHARE", "EACH ROW"],
      explain: "`FOR UPDATE` takes an exclusive row lock, so a second session's `FOR UPDATE` waits and then sees the committed `held_by`. `FOR SHARE` lets both sessions read the seat as free, and their updates then deadlock.",
    },
    {
      id: "07-invariant-match",
      type: "match",
      prompt: "Match each invariant to the database mechanism that enforces it.",
      pairs: [
        { left: "One booking per room per fixed 30-minute slot", right: "`UNIQUE (room_id, slot_start)`" },
        { left: "No two bookings of a room overlap in time", right: "`EXCLUDE USING gist (room_id WITH =, during WITH &&)`" },
        { left: "Take a seat only if nobody holds it", right: "`UPDATE … WHERE held_by IS NULL`" },
        { left: "Check a balance, then debit it", right: "`SELECT … FOR UPDATE`" },
        { left: "Reject a save made from a stale copy", right: "`… WHERE version = $3`" },
      ],
      explain: "Constraints protect an invariant no matter which code path writes. Locks and conditional updates protect read-then-write sequences on rows that already exist.",
    },
    {
      id: "07-flash-tstzrange",
      type: "flashcard",
      prompt: "Postgres range type for a booking's start and end, as timestamps with time zone",
      back: "`tstzrange`",
    },
    {
      id: "07-flash-read-committed",
      type: "flashcard",
      prompt: "Postgres's default isolation level",
      back: "Read committed",
    },
    {
      id: "07-flash-overlap",
      type: "flashcard",
      prompt: "Range operator that means \"overlaps\"",
      back: "`&&`",
    },
    {
      id: "07-slot-written",
      type: "written",
      prompt: "Two people click Book on the same 10:00 slot at the same moment. How does your design guarantee only one wins?",
      seconds: 180,
      model: `I don't trust an availability check in the app: under read committed both requests can read "free" and both insert. The database decides.

For fixed slots, \`bookings\` has \`UNIQUE (room_id, slot_start)\`. For free-form times, an exclusion constraint, \`EXCLUDE USING gist (room_id WITH =, during WITH &&)\` with \`btree_gist\`, limited to \`WHERE (status = 'confirmed')\` so cancellations free the time.

Both requests run their \`INSERT\`. The second waits for the first transaction, then fails with \`23505\` (unique) or \`23P01\` (exclusion), and the API maps that to \`409 Conflict\` with fresh availability. Ranges are \`[)\`, so 10:00–11:00 and 11:00–12:00 don't clash.

Retries are a separate problem: the client sends an \`Idempotency-Key\`, so the winner's retry after a timeout replays its \`201\` instead of hitting a confusing \`409\`.

If the flow needs a hold before payment, I'd use a conditional update: \`UPDATE slots SET held_by = $1, held_until = now() + interval '10 minutes' WHERE id = $2 AND (held_by IS NULL OR held_until < now())\`.`,
      keyPoints: [
        "Checking availability in the app and then inserting is a race under read committed: both requests can see the slot free",
        "The database enforces it: UNIQUE (room_id, slot_start) or an exclusion constraint on overlapping ranges (or a lock on an existing row, or serializable with retries)",
        "The losing insert fails with a constraint violation, which the API maps to 409 Conflict",
        "An Idempotency-Key keeps the winner's own retries from failing or double-booking",
      ],
      explain: "A uniqueness rule that matters is a database constraint, not an `if` in application code: the constraint holds across every server, request and code path.",
    },
    {
      id: "07-catalog",
      type: "written",
      board: true,
      prompt: "A product catalog serves 50,000 reads per second and 50 writes per second. Design it.",
      seconds: 1500,
      model: CATALOG_MODEL,
      keyPoints: [
        "Core requirements: a product page by slug, category browsing with filters and cursor pagination, keyword search, merchandiser edits visible within seconds",
        "Read-heavy at 1,000:1: Redis cache-aside in front of Postgres, with hit-rate math (~93% hits leave ~3,300 reads/s for the database)",
        "A Postgres primary takes the 50 writes/s; read replicas take cache misses and search queries",
        "Invalidation on write: delete the key after the commit and again after replica lag, version the listing keys, keep a jittered TTL as the backstop; checkout prices from the primary",
        "Images in object storage behind a CDN, with content-hashed, immutable URLs",
        "Key endpoints: GET /v1/products/{slug}, GET /v1/categories/{slug}/products?cursor=, GET /v1/search?q=, PATCH /v1/products/{id} with If-Match (412 on a stale edit)",
        "Search with Postgres full-text search (tsvector and GIN) on the replicas",
        "Simplicity: no sharding; 50 writes/s and ~10 GB fit one primary with room to spare",
      ],
      explain: "The prompt's numbers say reads are the whole problem. A cache and replicas answer them; sharding would solve a write problem this system doesn't have.",
    },
  ],
};

export default level;
