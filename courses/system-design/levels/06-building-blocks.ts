import type { FlowStep, Level } from "questie/authoring";
import { hl } from "questie/authoring";

// Objectives: trace a request through CDN, load balancer, app, cache and database; cache safely; put files in object storage and slow work in workers; start search and analytics in the database you have.

const PRODUCT_JSON = `{ "id": "p_77", "name": "Trail runner", "price_cents": 8900, "image_url": "https://cdn.example.com/img/p_77/3f9a.jpg" }`;

const FLOW_READ: FlowStep[] = [
  {
    from: "Browser", to: "CDN", label: "GET /v1/products/p_77", lang: "http",
    data: `GET /v1/products/p_77 HTTP/1.1
Host: api.example.com
Accept: application/json`,
    note: "DNS sends the browser to the nearest CDN edge. The edge has no fresh copy, so it forwards the request.",
  },
  {
    from: "CDN", to: "Load balancer", label: "forward to origin", lang: "http",
    data: `GET /v1/products/p_77 HTTP/1.1
Host: api.example.com
X-Forwarded-For: 203.0.113.7`,
  },
  {
    from: "Load balancer", to: "App server", label: "pick a healthy instance", lang: "text",
    data: `app-1  healthy   41 open connections
app-2  healthy   38 open connections   <- least connections
app-3  failing /healthz, no traffic`,
    note: "An L7 balancer terminates TLS, reads the path and routes. It only sends traffic to instances that pass their health check.",
  },
  {
    from: "App server", to: "Cache", label: "GET product:p_77", lang: "text",
    data: `GET product:p_77
(nil)`,
    note: "A cache miss.",
  },
  {
    from: "App server", to: "Database", label: "SELECT by primary key", lang: "sql",
    data: `SELECT id, name, price_cents, image_key
FROM products
WHERE id = 'p_77';`,
  },
  {
    from: "Database", to: "App server", label: "1 row",
    data: `{ "id": "p_77", "name": "Trail runner", "price_cents": 8900, "image_key": "img/p_77/3f9a.jpg" }`,
  },
  {
    from: "App server", to: "Cache", label: "SET with a TTL", lang: "text",
    data: `SET product:p_77 '{"id":"p_77","name":"Trail runner","price_cents":8900,...}' EX 300`,
    note: "For the next 5 minutes, reads of this product skip the database.",
  },
  {
    from: "App server", to: "Load balancer", label: "200 OK", lang: "http",
    data: `HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: public, max-age=60

${PRODUCT_JSON}`,
  },
  { from: "Load balancer", to: "CDN", label: "200 OK" },
  {
    from: "CDN", to: "Browser", label: "200 OK, kept 60 s", data: PRODUCT_JSON,
    note: "Public product data with `max-age=60`: for the next minute the edge answers by itself.",
  },
];

const CACHE_ASIDE = `async function getProduct(id: string) {
  const key = \`product:\${id}\`;
  const hit = await redis.get(key);
  if (hit) return JSON.parse(hit);

  const row = await db.one("SELECT * FROM products WHERE id = $1", [id]);
  const ttl = 300 + Math.floor(Math.random() * 60); // jitter
  await redis.set(key, JSON.stringify(row), { EX: ttl });
  return row;
}

async function updatePrice(id: string, cents: number) {
  await db.query("UPDATE products SET price_cents = $1 WHERE id = $2", [cents, id]);
  await redis.del(\`product:\${id}\`); // after commit: the next read reloads it
}`;

const UPLOAD = `sequenceDiagram
  participant C as Client
  participant A as API
  participant D as Postgres
  participant S as Object storage
  C->>A: POST /v1/files with name, size and type
  A->>D: insert a files row, status pending
  A-->>C: 201 with the file id and a pre-signed PUT URL
  C->>S: PUT the bytes to the signed URL
  S-->>C: 200
  C->>A: POST /v1/files/f_9a2/complete
  A->>S: HEAD the object, check size and type
  A->>D: mark the row ready
  A-->>C: 200, the file is ready`;

const CLAIM = `-- Claim one job and commit at once. Do the work after the commit.
UPDATE jobs
SET status = 'running',
    attempts = attempts + 1,
    locked_until = now() + interval '5 minutes'
WHERE id = (
  SELECT id FROM jobs
  WHERE (status = 'queued' AND run_at <= now())
     OR (status = 'running' AND locked_until < now())  -- a dead worker's lease ran out
  ORDER BY run_at
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING id, kind, payload;`;

const FTS = `ALTER TABLE products ADD COLUMN search tsvector GENERATED ALWAYS AS
  (to_tsvector('english', name || ' ' || coalesce(description, ''))) STORED;
CREATE INDEX products_search_idx ON products USING gin (search);

SELECT id, name
FROM products
WHERE search @@ websearch_to_tsquery('english', 'waterproof trail shoes')
ORDER BY ts_rank(search, websearch_to_tsquery('english', 'waterproof trail shoes')) DESC
LIMIT 20;`;

const PHOTO_MODEL = `### Assumptions and scale
All numbers are ballparks.
- Consumer photo app (iOS, Android, web). One company, no tenants. Accounts are public: any signed-in user can see any photo.
- Scope: upload a photo with a caption; follow and unfollow users; a home feed of followed users' photos, newest first, paginated; a profile grid of one user's photos.
- 1M registered users, 100k DAU. The backend runs in one region; a CDN delivers images worldwide.
- Uploads: ~100k photos/day ≈ 1.2/s average, ~4/s at peak (3×). Max 20 MB per upload; ~500 KB on average after the client compresses.
- Feed: ~10 opens per DAU per day ≈ 1M requests/day ≈ 12/s average, ~35/s at peak. 20 photos per page, so ~700 image loads/s at peak.
- Follows: 100 per user on average, capped at 5,000 → ~100M rows.
- Read:write ≈ 10:1 for API calls; far higher for image bytes.
- Storage per photo: original 500 KB + feed size 150 KB + thumbnail 20 KB ≈ 670 KB → ~67 GB/day, ~25 TB/year in object storage. Metadata ~1 KB per photo → ~37 GB/year in Postgres; follows ~10 GB.
- Retention: photos stay until the user deletes them.
- Consistency: the owner sees a photo as soon as it's processed; followers within a minute (eventual is fine).
- Out of scope: likes, comments, video, stories, DMs, search, a ranked feed, notifications, private accounts, deleting or editing photos, moderation beyond type and size checks.

### Functional requirements
Core:
1. Upload a photo with a caption.
2. Follow and unfollow a user.
3. Home feed: photos from people I follow, newest first, paginated.
4. Profile grid: one user's photos, newest first, paginated.

Out of scope: the list above.

### Non-functional requirements
- Feed and grid API p95 < 300 ms server-side; images from CDN edges with a > 95% hit rate.
- A new photo is ready for its owner within 10 s p95 after the upload finishes.
- Availability 99.9% (≈ 8.8 h of downtime a year) for reads and uploads.
- Durability: an acknowledged upload is never lost. Object storage, plus Postgres backups with point-in-time recovery (RPO ≤ 5 min).
- Security: the bucket is neither public nor listable; uploads only through signed URLs; location data stripped from published images.

### Data model
| Table | Key columns | Constraints and indexes |
|---|---|---|
| \`users\` | \`id\`, \`username\`, \`created_at\` | PK \`id\`; UNIQUE \`username\` |
| \`follows\` | \`follower_id\`, \`followee_id\`, \`created_at\` | PK \`(follower_id, followee_id)\`; \`CHECK (follower_id <> followee_id)\`; index \`(followee_id)\` |
| \`photos\` | \`id\`, \`owner_id\`, \`caption\`, \`status\`, \`original_key\`, \`upload_key\`, \`width\`, \`height\`, \`created_at\` | \`CHECK (status IN ('pending', 'processing', 'ready', 'failed'))\`; UNIQUE \`(owner_id, upload_key)\`; index \`(owner_id, created_at DESC, id DESC)\` |
| \`jobs\` | \`id\`, \`kind\`, \`payload\`, \`status\`, \`attempts\`, \`run_at\`, \`locked_until\` | index \`(status, run_at)\` |

- Core invariant: feeds and grids show only \`ready\` photos, so nobody sees a photo before its renditions exist. Every read query filters \`status = 'ready'\`.
- The follows PK makes a repeated follow a no-op. UNIQUE \`(owner_id, upload_key)\` makes a retried create return the same photo.
- Rendition keys derive from the id (\`r/{id}/thumb.jpg\`, \`r/{id}/feed.jpg\`), so they need no table.

### API
Every call sends \`Authorization: Bearer <token>\`; the user id comes from the token. Errors are RFC 9457 problem details. Lists take \`cursor\` and \`limit\` (default 20, max 50) and return \`next_cursor\`.

| Requirement | Endpoint | Key fields | Status codes |
|---|---|---|---|
| Upload, step 1 | \`POST /v1/photos\` with an \`Idempotency-Key\` header | In: \`content_type\`, \`size_bytes\`, \`caption\`. Out: \`id\`, \`status\`, \`upload_url\` (pre-signed PUT, 10 min) | \`201\` + \`Location\`; \`422\` bad type or > 20 MB; \`401\`; \`429\` |
| Upload, step 2 | \`PUT <upload_url>\`, straight to object storage | The image bytes | \`200\`; \`403\` once expired |
| Upload, step 3 | \`POST /v1/photos/{id}/complete\` | Out: \`status: "processing"\` | \`202\`; a repeat returns the current status; \`404\` if not yours; \`422\` if the object is missing or too big |
| Photo | \`GET /v1/photos/{id}\` | \`status\`, \`caption\`, \`owner\`, \`thumb_url\`, \`feed_url\`, \`created_at\` | \`200\`; \`404\` |
| Follow | \`PUT /v1/me/following/{user_id}\` | none | \`204\`, idempotent; \`404\` unknown user; \`422\` self-follow |
| Unfollow | \`DELETE /v1/me/following/{user_id}\` | none | \`204\`, idempotent |
| Home feed | \`GET /v1/feed?cursor=&limit=\` | \`items[]\` (\`id\`, \`owner\`, \`caption\`, \`feed_url\`, \`created_at\`), \`next_cursor\` | \`200\` |
| Profile grid | \`GET /v1/users/{id}/photos?cursor=&limit=\` | \`items[]\` with \`thumb_url\`, \`next_cursor\` | \`200\`; \`404\` |

### High-level design
Components: CDN, load balancer, 2+ stateless API servers in two zones, a Postgres primary with a standby in another zone, a private object storage bucket, 2+ thumbnail workers.

Upload path:
1. \`POST /v1/photos\`: the API checks type and size, inserts a \`pending\` row and signs a PUT URL for the key \`o/{id}\` and that content type.
2. The client PUTs the bytes straight to the bucket.
3. \`POST /v1/photos/{id}/complete\`: the API HEADs the object (it exists, ≤ 20 MB), then in one transaction sets \`processing\` and inserts a \`jobs\` row. Returns \`202\`.
4. A worker claims the job (\`FOR UPDATE SKIP LOCKED\` with a \`locked_until\` lease) and commits. Then it downloads the original, strips location data, writes the \`thumb\` and \`feed\` renditions and sets \`ready\`.
5. The client polls \`GET /v1/photos/{id}\` until \`ready\`.

Feed path:
1. \`GET /v1/feed\`: the API runs the feed query and returns ids, captions and CDN URLs.
2. Images load from \`img.example.com/r/{id}/feed.jpg\`; misses go to the bucket. Renditions never change, so they're served with \`Cache-Control: public, max-age=31536000, immutable\`.

### Deep dives
1. Upload path
- The URL is signed for one key, one content type and 10 minutes. A pre-signed PUT doesn't cap the size by itself, so \`complete\` checks the object before accepting it.
- Why a queue at only 4 uploads/s: rendering takes seconds of CPU and can fail. Inside the request it would make uploads slow and fragile. A Postgres \`jobs\` table is enough, and the job row is inserted in the same transaction as the status change, so it can't be lost.
- Retries: 5 attempts with backoff, then \`failed\` and an alert. Renditions go to fixed keys, so a rerun overwrites them with the same output.
- Cleanup: a lifecycle rule and a nightly job delete originals still \`pending\` after 24 h.

2. Feed query (fan-out on read)
- \`SELECT … FROM follows f CROSS JOIN LATERAL (SELECT … FROM photos p WHERE p.owner_id = f.followee_id AND p.status = 'ready' AND (p.created_at, p.id) < (:ts, :id) ORDER BY p.created_at DESC, p.id DESC LIMIT 20) p WHERE f.follower_id = :me ORDER BY p.created_at DESC, p.id DESC LIMIT 20\`
- The \`(owner_id, created_at DESC, id DESC)\` index makes each followee a short range scan: 100 followees read at most 2,000 index entries, a few ms. 35 feeds/s is a small fraction of one Postgres.
- The \`(created_at, id)\` cursor stays stable while new photos arrive.

3. Bytes and the CDN
- Peak images: 700/s × ~150 KB ≈ 105 MB/s (~0.8 Gbit/s), about 3 TB/day. That's why bytes never touch the API servers.
- At a 95% hit rate the bucket sees ~35 requests/s.

### Not yet
| Addition | Trigger |
|---|---|
| Precomputed timelines (fan-out on write) or a Redis feed cache | Feed p95 > 300 ms, > ~1,000 feed reads/s, or many users following thousands |
| Read replicas | Primary CPU > ~60% at peak from reads |
| Sharding | Writes in the thousands/s or metadata in the TBs; today ~4 writes/s and ~37 GB/year |
| A message broker | > ~1,000 jobs/s, or several consumers need upload events |
| Multi-region | An NFR for regional failover or data residency |`;

const level: Level = {
  id: "06-building-blocks",
  order: 6,
  title: "Building blocks",
  theory: [
    {
      title: "The request path",
      tip: "If an app server can die without anyone noticing, it's stateless enough.",
      blocks: [
        { kind: "flow", actors: ["Browser", "CDN", "Load balancer", "App server", "Cache", "Database"], steps: FLOW_READ, caption: "A product read that misses every cache on the way in" },
        {
          kind: "md",
          text: `| | L4 load balancer | L7 load balancer |
|---|---|---|
| Sees | IP addresses and ports | Method, path, headers, cookies |
| Can | Spread TCP connections, pass TLS through | Terminate TLS, route by path, retry, rate-limit |
| Pick it for | Raw throughput, non-HTTP protocols | Almost every web app |

**Stateless app servers** keep no user state in process memory. Sessions live in Redis or the database, or in a signed token. Then any instance can serve any request, you scale out by adding instances, and a crash loses nothing. The balancer probes a health endpoint such as \`/healthz\` and stops routing to instances that fail it.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "06-p-l7",
            type: "quiz",
            prompt: "`/api/*` must go to the app servers and `/assets/*` to a static file bucket. Which balancer can route that?",
            options: [
              "An L7 balancer: it reads the request path",
              "An L4 balancer: it reads the destination port",
              "Either, as long as TLS is passed through",
              "Neither; this needs DNS records per path",
            ],
            answer: 0,
            explain: "Paths live inside the HTTP request, which only an L7 balancer parses. An L4 balancer sees addresses and ports, and DNS knows nothing about paths.",
          },
        },
      ],
    },
    {
      title: "Caching",
      tip: "Cache what is hot, read-mostly and expensive. Delete on write; let the TTL catch the rest.",
      blocks: [
        { kind: "code", lang: "ts", src: CACHE_ASIDE, title: "Cache-aside", highlight: hl(CACHE_ASIDE, "redis.get", "redis.set", "redis.del") },
        {
          kind: "md",
          text: `**Cache-aside**: read the cache; on a miss, read the database and fill the cache with a TTL. On a write, update the database, then delete the key. Deleting beats overwriting, because two concurrent writers can't leave the older value behind, and the TTL heals any race that's left.

- **Write-through** updates the cache and the database on every write: reads stay warm, writes get slower.
- **Write-back** writes to the cache and flushes to the database later: fast writes, but a cache crash loses data. Rarely right for primary data.

Cache what is hot (read often), read-mostly (changes rarely) and expensive (joins, aggregates, remote calls). Don't cache what must be exact at the moment of use, such as a balance at checkout.

**Stampedes.** When a hot key expires, thousands of requests miss at once and all hit the database. Coalesce them: one request rebuilds the key while the rest wait for it or get the stale value. Add jitter to TTLs so keys don't expire in the same second.

A **CDN** caches at the edge. Static assets with content-hashed names get \`Cache-Control: public, max-age=31536000, immutable\`; public API responses can take a short \`max-age\`; anything per user is \`private\` or \`no-store\`.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "06-p-stampede",
            type: "quiz",
            prompt: "A product key read 5,000 times a second expires, and database load spikes every 5 minutes. What's the fix?",
            options: [
              "Let one request rebuild the key while the others wait or get the stale value",
              "Raise the TTL to 24 hours",
              "Add a read replica to absorb the spike",
              "Remove the TTL from hot keys",
            ],
            answer: 0,
            explain: "The spike is thousands of identical misses at the same moment; coalescing turns them into one query. A longer TTL makes the spikes rarer, a replica absorbs the herd without stopping it, and no TTL means stale data forever.",
          },
        },
      ],
    },
    {
      title: "Files go to object storage",
      tip: "The database knows about the file. Object storage holds it.",
      blocks: [
        { kind: "mermaid", src: UPLOAD, caption: "Upload with a pre-signed URL: the bytes skip the app servers" },
        {
          kind: "md",
          text: `| In Postgres | In object storage |
|---|---|
| \`id\`, \`tenant_id\`, \`owner_id\` | The bytes |
| \`object_key\`, \`content_type\`, \`size_bytes\` | Thumbnails and other renditions |
| \`status\` (\`pending\`, \`ready\`), \`created_at\` | Exports and backups |

- **Pre-signed URLs** are signed for one key, one method and a few minutes. Uploads go straight from the client to storage; private downloads use a pre-signed \`GET\`.
- A **CDN** in front of the bucket serves public media from the edge.
- **Lifecycle rules** delete abandoned uploads and expired exports, and move old objects to cheaper storage classes.
- A pre-signed PUT doesn't cap the size by itself, so check the object with a \`HEAD\` before you mark it ready.

Never put large blobs in the database. They bloat backups and replicas, push hot rows out of memory, and tie up app servers that have to stream the bytes.`,
        },
      ],
      sources: [{ url: "https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html", title: "Amazon S3: Pre-signed URLs" }],
    },
    {
      title: "Queues and workers",
      tip: "The request records the work. A worker does it, and must be safe to run twice.",
      blocks: [
        {
          kind: "md",
          text: `Slow or unreliable work leaves the request: emails, thumbnails, webhooks, exports, calls to third-party APIs. The request records the job and returns; a worker does it.

- **At-least-once delivery.** A worker can finish a job and crash before acknowledging it, so the job runs again. Make consumers idempotent: record a dedupe key (job id, event id) under a unique constraint, or make the effect repeatable, like writing a thumbnail to a fixed key.
- Retries with backoff, then a dead-letter queue (DLQ) after N attempts. Alert on its depth, and replay messages once the bug is fixed.
- **Visibility timeout.** A claimed message is hidden from other workers and reappears if it isn't acknowledged in time. Set it longer than the slowest job.
- Scheduled jobs (nightly invoices, cleanup) are enqueued by a scheduler with a unique key per run, so a run never happens twice.

At small scale a Postgres table is enough, and the job is enqueued in the same transaction as the business write:`,
        },
        { kind: "code", lang: "sql", src: CLAIM, title: "A Postgres job queue", highlight: hl(CLAIM, "SKIP LOCKED", "locked_until =") },
        {
          kind: "md",
          text: "`SKIP LOCKED` lets each worker skip rows that another worker is claiming, so they take different jobs without waiting. The row lock ends at commit; from then on `locked_until` is the lease, playing the visibility timeout. Move to a managed queue or a broker at thousands of jobs per second, for fan-out to many consumers, or for a replayable event log.",
        },
        {
          kind: "practice",
          challenge: {
            id: "06-p-lease",
            type: "quiz",
            prompt: "Jobs take up to 4 minutes, but `locked_until` is set to 30 seconds after the claim. What happens?",
            options: [
              "Another worker claims the same job while the first is still running it",
              "The job fails after 30 seconds and moves to the DLQ",
              "Other workers wait until the first worker finishes",
              "Nothing: `SKIP LOCKED` keeps other workers away until the job is done",
            ],
            answer: 0,
            explain: "The row lock ended when the claim committed, so only the lease protects the job. Set the lease longer than the slowest job, or extend it while the work runs.",
          },
        },
      ],
      sources: [{ url: "https://www.postgresql.org/docs/current/sql-select.html", title: "PostgreSQL: SELECT, the locking clause" }],
    },
    {
      title: "Search and analytics",
      tip: "Search starts as an index in the database you already run.",
      blocks: [
        {
          kind: "md",
          text: "Start with what you have. B-tree indexes cover exact filters. For keywords, Postgres full-text search, a `tsvector` column with a GIN index, handles millions of rows:",
        },
        { kind: "code", lang: "sql", src: FTS, title: "Postgres full-text search", highlight: hl(FTS, "USING gin", "WHERE search @@") },
        {
          kind: "md",
          text: `Add a search engine (OpenSearch or Elasticsearch) when you need relevance tuning, typo tolerance, synonyms, facet counts, or a corpus and query rate Postgres can't serve well. It's a second store: the database stays the source of truth, and the index is fed by events (an outbox or a queue) or by change data capture (CDC). It lags by seconds and can be rebuilt from the database.

Analytics don't run on the OLTP primary: a scan over months of orders competes with checkout for CPU, I/O and memory. Point reports at a replica first. Move them to a columnar warehouse, loaded by CDC or batch jobs, when they need joins over billions of rows.`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "06-components-match",
      type: "match",
      prompt: "Match each component to its job.",
      pairs: [
        { left: "CDN", right: "Serves static files and public media from edges near users" },
        { left: "Load balancer", right: "Spreads requests across healthy app servers" },
        { left: "Redis cache", right: "Keeps hot, read-mostly data in memory" },
        { left: "Object storage", right: "Holds file bytes while the database keeps their metadata" },
        { left: "Queue and workers", right: "Runs slow or unreliable work outside the request" },
        { left: "Search engine", right: "Ranks keyword matches with typo tolerance and facets" },
        { left: "Data warehouse", right: "Runs analytics scans away from the OLTP primary" },
      ],
      explain: "Each component takes one kind of load off the app servers or the primary database. Add one only when a number or a requirement calls for it.",
    },
    {
      id: "06-request-worker-sort",
      type: "sort",
      prompt: "Where does each step of handling an order or an upload belong?",
      buckets: ["In the request", "In a worker"],
      items: [
        { text: "Check that the user may upload to this album", bucket: 0 },
        { text: "Validate the declared size and content type", bucket: 0 },
        { text: "Insert the order row", bucket: 0 },
        { text: "Return the new order's id", bucket: 0 },
        { text: "Send the confirmation email", bucket: 1 },
        { text: "Render three thumbnail sizes", bucket: 1 },
        { text: "Build a 200 MB CSV export", bucket: 1 },
        { text: "Deliver a webhook to a customer's server", bucket: 1 },
        { text: "Update the product in the search index", bucket: 1 },
      ],
      explain: "The request does what the response depends on: auth, validation and the core write. Anything slow, retryable or dependent on another system goes to a worker.",
    },
    {
      id: "06-cache-write-quiz",
      type: "quiz",
      prompt: "After `UPDATE products SET price_cents = 7900 WHERE id = 'p_77'` commits, what should cache-aside code do with `product:p_77`?",
      options: [
        "Delete it, so the next read loads the new row",
        "Nothing: the TTL will expire it soon enough",
        "Set it to the new row before the transaction commits",
        "Flush the whole cache so nothing stale remains",
      ],
      answer: 0,
      explain: "Deleting after the commit is simple and safe, and the TTL only bounds how long a missed delete stays wrong. Writing before the commit can cache a value that rolls back, and flushing everything sends every read to the database at once.",
    },
    {
      id: "06-redelivery-quiz",
      type: "quiz",
      prompt: "A worker sends a receipt email, then crashes before acknowledging the message. What happens, and what does that require?",
      options: [
        "The message is redelivered, so the worker must dedupe, for example on the order id",
        "The message is lost, so the queue needs exactly-once delivery",
        "The queue sees that the email went out and drops the message",
        "The message moves straight to the dead-letter queue",
      ],
      answer: 0,
      explain: "An unacknowledged message comes back after the visibility timeout: that's at-least-once delivery. Dedupe on the order id, and pass it to the email provider as an idempotency key if it accepts one: a local record alone can't rule out a crash between sending and recording.",
    },
    {
      id: "06-search-tf",
      type: "multi",
      style: "truefalse",
      prompt: "Postgres full-text search with a GIN index is a reasonable first choice for keyword search over 2 million products.",
      options: ["True", "False"],
      answers: [0],
      explain: "A `tsvector` column with a GIN index handles millions of rows with no second store to keep in sync. Add a search engine when you need typo tolerance, relevance tuning or facets at scale.",
    },
    {
      id: "06-photos-multi",
      type: "multi",
      prompt: "A photo app stores user uploads. Which choices are sound?",
      options: [
        "Bytes in object storage, a metadata row in Postgres",
        "Uploads go straight to storage with a pre-signed PUT",
        "A worker renders thumbnails after the upload completes",
        "Images in a `bytea` column, so backups include them",
        "Every upload streams through the API so it can be checked",
        "The app server serves each image so it can set headers",
      ],
      answers: [0, 1, 2],
      explain: "Large bytes belong in object storage and move between the client and storage directly. Checks run on the metadata and on the stored object, and a CDN serves the images.",
    },
    {
      id: "06-path-order",
      type: "order",
      prompt: "A shopper opens a product page and every cache misses. Put the hops in order.",
      steps: [
        "The browser sends `GET /v1/products/p_77` to the nearest CDN edge",
        "The edge misses and forwards the request to the origin",
        "The load balancer picks a healthy app server",
        "The app server checks Redis and misses",
        "The app server reads the row from Postgres",
        "The app server stores the row in Redis with a TTL and responds",
      ],
      explain: "Each layer answers if it can and passes the request inward if it can't. Filling the cache on the way out means the next request stops earlier.",
    },
    {
      id: "06-dlq-cloze",
      type: "cloze",
      prompt: "Complete the sentence.",
      text: "After 5 failed attempts with backoff, the queue moves the message to a {{1}}, where someone can inspect it and replay it once the bug is fixed.",
      blanks: [{ answers: ["dead-letter queue", "dead letter queue", "DLQ"] }],
      bank: ["dead-letter queue", "visibility timeout", "outbox table", "read replica"],
      explain: "A DLQ stops a poison message from being retried forever and blocking other work. Alert on its depth: nothing in it gets done until someone looks.",
    },
    {
      id: "06-flash-stampede",
      type: "flashcard",
      prompt: "Many requests rebuild the same expired cache key at once",
      back: "Cache stampede",
    },
    {
      id: "06-flash-presigned",
      type: "flashcard",
      prompt: "Short-lived URL that lets a client upload straight to the bucket",
      back: "Pre-signed URL",
    },
    {
      id: "06-flash-skip-locked",
      type: "flashcard",
      prompt: "Postgres clause that lets workers claim different queued rows without waiting",
      back: "`FOR UPDATE SKIP LOCKED`",
    },
    {
      id: "06-pdf-written",
      type: "written",
      prompt: "Users upload 50 MB PDFs. Walk the upload path and say where each piece of data lives.",
      seconds: 240,
      model: `The bytes never pass through the app servers or the database.

1. The client calls \`POST /v1/files\` with name, size and type. The API checks auth, the tenant's quota and the 50 MB limit, inserts a \`files\` row (\`pending\`, object key \`t_17/f_9a2.pdf\`) and returns a pre-signed PUT URL for that key, valid for 15 minutes.
2. The client PUTs the PDF straight to object storage. 50 MB fits in one PUT; multipart upload helps on flaky connections.
3. The client calls \`POST /v1/files/{id}/complete\`, or a storage event fires. The API HEADs the object, checks size and type, and marks the row \`ready\`. A worker scans it for malware and renders a preview.
4. Downloads: the API checks access and returns a short-lived pre-signed GET.

Where data lives: bytes and previews in the bucket; owner, tenant, key, size and status in Postgres; the preview job in the queue. A lifecycle rule deletes objects whose row never became \`ready\`.`,
      keyPoints: [
        "Bytes go straight to object storage with a short-lived pre-signed PUT, not through the app servers",
        "A metadata row (owner, tenant, object key, size, status) lives in Postgres; the blob never does",
        "Completion is confirmed by a complete call or a storage event, and the object is checked before it is marked ready",
        "Slow work (scan, preview) runs in a worker; downloads use a pre-signed GET after an access check",
      ],
      explain: "Interviewers listen for the split: the database knows about the file, object storage holds it, and the app servers only sign URLs.",
    },
    {
      id: "06-photo-upload",
      type: "written",
      board: true,
      prompt: "Design how a photo-sharing app stores uploads and shows them to followers.",
      seconds: 1800,
      model: PHOTO_MODEL,
      keyPoints: [
        "Core requirements: upload a photo with a caption, follow and unfollow, a paginated home feed of followed users' photos, a profile grid",
        "Upload with a pre-signed PUT straight to object storage, confirmed by a complete call; the API never proxies the bytes",
        "Metadata, follows and jobs in Postgres; originals and renditions in object storage",
        "A worker renders thumbnails from a queue so uploads stay fast; feeds show only photos whose status is ready",
        "Images served through a CDN with immutable, long-cached URLs",
        "The feed is a fan-out-on-read query over follows and photos, using an (owner_id, created_at, id) index and cursor pagination",
        "Key endpoints: POST /v1/photos with an Idempotency-Key (returns the upload URL), POST /v1/photos/{id}/complete, PUT and DELETE /v1/me/following/{id}, GET /v1/feed?cursor=",
        "Simplicity: one Postgres with no cache, sharding or broker at ~35 feed requests/s; precomputed timelines only when feed latency or follow counts demand them",
      ],
      explain: "Most of this design is deciding what not to build. At this scale one Postgres, a bucket and a CDN carry the load, and the real work is in the upload path and the feed query.",
    },
  ],
};

export default level;
