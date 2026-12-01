import type { FlowStep, Level } from "questie/authoring";
import { hl } from "questie/authoring";

// Objectives: walk a URL shortener end to end in an interview, from requirements and numbers to the API, a one-database design, two deep dives and what to add later.

const DDL = `CREATE TABLE links (
  code         text PRIMARY KEY,        -- 7 random base62 chars, or a custom alias
  long_url     text NOT NULL,
  owner_key_id bigint NOT NULL REFERENCES api_keys(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz              -- NULL: no expiry
);

CREATE TABLE click_counts (
  code   text PRIMARY KEY REFERENCES links(code) ON DELETE CASCADE,
  clicks bigint NOT NULL DEFAULT 0
);`;

const HLD = `flowchart LR
  C[Browser or API client] --> LB[Load balancer]
  LB --> APP[App servers, stateless]
  APP -- "1: look up code" --> R[(Redis)]
  APP -- "2: on a miss" --> PG[(Postgres primary)]
  PG -. replication .-> SB[(Standby)]
  APP -- "click event" --> Q[[Queue]]
  Q --> W[Count worker]
  W -- "batched upsert" --> PG`;

const INSERT_CODE = `-- $1: 7 random base62 chars from a CSPRNG, or the alias the caller asked for
INSERT INTO links (code, long_url, owner_key_id, expires_at)
VALUES ($1, $2, $3, $4)
ON CONFLICT (code) DO NOTHING
RETURNING code;
-- one row:                created, 201
-- no row, random code:    draw a new code and try again (at most 3 times)
-- no row, custom alias:   409 Conflict`;

const UPSERT_COUNTS = `-- once per code per batch, every few seconds
INSERT INTO click_counts (code, clicks)
SELECT $1, $2 WHERE EXISTS (SELECT 1 FROM links WHERE code = $1)
ON CONFLICT (code) DO UPDATE SET clicks = click_counts.clicks + EXCLUDED.clicks;`;

const FLOW_REDIRECT: FlowStep[] = [
  {
    from: "Browser", to: "App", label: "GET /x7Kp2Qa", lang: "http",
    data: `GET /x7Kp2Qa HTTP/1.1
Host: s.example`,
    note: "The load balancer picked this app server; any of them would do.",
  },
  {
    from: "App", to: "Redis", label: "cache lookup", lang: "text",
    data: `GET link:x7Kp2Qa
(nil)`,
    note: "A miss: nobody clicked this code since its entry expired.",
  },
  {
    from: "App", to: "Postgres", label: "read by primary key", lang: "sql",
    data: `SELECT long_url, expires_at FROM links WHERE code = 'x7Kp2Qa';`,
    note: "One index lookup, about a millisecond. The app checks `expires_at` here: an expired link gets `410 Gone`.",
  },
  {
    from: "App", to: "Redis", label: "cache it", lang: "text",
    data: `SET link:x7Kp2Qa "https://shop.example.com/spring-sale" EX 3600`,
    note: "One hour, or less if the link expires sooner. `DELETE /v1/links/x7Kp2Qa` also deletes this key.",
  },
  {
    from: "App", to: "Browser", label: "302 Found", lang: "http",
    data: `HTTP/1.1 302 Found
Location: https://shop.example.com/spring-sale`,
    note: "Browsers don't cache a `302` unless headers say so, so the next click comes back here and gets counted.",
  },
  {
    from: "App", to: "Queue", label: "click event, not awaited",
    data: `{ "code": "x7Kp2Qa", "at": "2027-03-08T14:02:11Z" }`,
    note: "The redirect never waits on counting. If the queue is slow, redirects stay fast.",
  },
];

const level: Level = {
  id: "09-url-shortener",
  order: 9,
  title: "URL shortener",
  theory: [
    {
      title: "Requirements and numbers",
      tip: "Three requirements and five numbers. Most of the design follows from them.",
      blocks: [
        {
          kind: "md",
          text: `*Minutes 0–5 of 45.*

**Core requirements**, confirmed with the interviewer and written on the board:
1. Shorten a URL, with an optional custom alias and expiry.
2. Redirect a short code to its URL.
3. Count clicks per link.

**Out of scope**, also written down: account management beyond API keys, editing a link's destination, analytics dashboards.

| Number | Ballpark | What it decides |
|---|---|---|
| New links | 100M/year ≈ 275k/day ≈ **3 writes/s** | Writes are trivial for one primary |
| Redirects | 100:1 → **~300/s** average, **~1k/s** peak | The redirect path gets the attention |
| Redirect latency | p99 < 50 ms, server-side | One indexed lookup or a cache hit |
| Availability | 99.9%+ (≤ 8.8 h down a year) | A standby with failover, not multi-region |
| Storage | ~500 B/link → ~50 GB/year → **~250 GB** in 5 years | Fits one node: no sharding |

All ballparks. Say them out loud and let the interviewer correct them.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "09-p-peak-redirects",
            type: "quiz",
            prompt: "Writes are ~3/s, reads are 100× writes, and peak is about 3× average. How many redirects per second must the design handle at peak?",
            options: ["About 1,000/s", "About 300/s", "About 100/s", "About 30,000/s"],
            answer: 0,
            explain: "3 × 100 = 300/s on average, × 3 at peak ≈ 900, so call it 1k/s. Size for the peak, not the average.",
          },
        },
      ],
    },
    {
      title: "Entities and API",
      tip: "One endpoint per requirement, with its status codes. The redirect is an endpoint too.",
      blocks: [
        { kind: "md", text: "*Minutes 5–13: entities, then the API.*" },
        { kind: "code", lang: "sql", src: DDL, title: "Two tables", highlight: hl(DDL, "code         text PRIMARY KEY", "clicks bigint") },
        {
          kind: "md",
          text: `The primary key on \`code\` is the only index the redirect needs, and it keeps random codes and aliases unique in one namespace. No index on \`owner_key_id\`: no endpoint lists a key's links.

| Requirement | Endpoint | Success | Errors |
|---|---|---|---|
| Shorten | \`POST /v1/links\` \`{url, alias?, expires_at?}\` | \`201\` \`{code, short_url}\` | \`422\` bad URL, \`409\` alias taken |
| Redirect | \`GET /{code}\` | \`302\`, \`Location: <long_url>\` | \`404\` unknown, \`410\` expired |
| Click counts | \`GET /v1/links/{code}\` | \`200\` \`{long_url, clicks, expires_at}\` | \`404\` |
| Remove | \`DELETE /v1/links/{code}\` | \`204\` | \`404\` |

- **Auth:** \`/v1\` calls carry an API key. It resolves to \`owner_key_id\`, so stats and delete run \`WHERE code = $1 AND owner_key_id = $2\`, and another key's link is a plain \`404\`.
- **Limits:** per key. Over the limit, \`429 Too Many Requests\` with \`Retry-After\`.
- **Retries:** \`POST\` takes an \`Idempotency-Key\`. A client retrying after a timeout gets its original \`201\`, not a \`409\` for its own alias.
- **301 or 302:** a \`301\` is cacheable by default, so browsers stop asking you: clicks go uncounted, and a deleted link keeps working for them. Use \`302\`.

Reserve aliases that clash with routes, like \`v1\`.`,
        },
      ],
      sources: [
        { url: "https://www.rfc-editor.org/rfc/rfc9110", title: "RFC 9110: HTTP Semantics (§15.4 redirection)" },
        { url: "https://www.rfc-editor.org/rfc/rfc6585", title: "RFC 6585: 429 Too Many Requests" },
      ],
    },
    {
      title: "High-level design",
      tip: "Every box needs a number or a requirement behind it. If you can't name one, erase the box.",
      blocks: [
        { kind: "mermaid", src: HLD, caption: "Redirects read through Redis; clicks are counted off the request path" },
        {
          kind: "md",
          text: `*Minutes 13–28.* A redirect: the load balancer picks any app server, the app reads the code from Redis or, on a miss, from Postgres, answers \`302\`, and drops a click event on the queue without waiting. A worker drains the queue and adds counts in batches.

| Box | Earned by |
|---|---|
| Postgres primary + standby | 250 GB and 3 writes/s fit one node; the standby covers 99.9% |
| Redis | Spikes: a link pushed to millions of phones can bring ~10k clicks/s to **one** code for minutes. Cached codes also keep redirecting through a failover of a minute or two |
| Queue + worker | No write on the redirect path; 1k clicks/s become a few batched writes |

Redis is not there for average load: 1k primary-key reads/s is well within one Postgres.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "09-p-cache-down",
            type: "quiz",
            prompt: "Redis restarts empty during the evening peak of 1k redirects/s. What happens?",
            options: [
              "Misses fall through to Postgres, which handles 1k key lookups/s while the cache refills",
              "Redirects fail with `503` until a job reloads the hot codes into Redis",
              "Every code must be loaded into Redis before traffic resumes",
              "Postgres falls over, since 1k reads/s is beyond one primary",
            ],
            answer: 0,
            explain: "Cache-aside treats Redis as an optimization: a miss reads Postgres and refills the entry. At these numbers the cache is not a single point of failure.",
          },
        },
      ],
    },
    {
      title: "Deep dive: generating codes",
      tip: "Random codes plus a unique constraint. Let the database settle collisions.",
      blocks: [
        {
          kind: "md",
          text: `*Minutes 28–33.* The interviewer asks how codes are made.

| Approach | How | Cost |
|---|---|---|
| **Random + unique** | 7 random base62 chars; insert; on conflict, draw again | A retry about once per 7,000 inserts by year 5 |
| Counter + base62 | A sequence, encoded in base62 | Guessable: anyone can walk every link. Several writers need ranges or an ID service |
| Hash of the URL | First 7 chars of \`base62(sha256(url))\` | Collisions still need the check, and two owners of one URL would share a code |

62^7 ≈ 3.5 trillion codes. After 5 years there are ~500M links, so a fresh code is taken with probability 500M / 3.5T ≈ 1 in 7,000. That's ~35,000 collisions over 5 years: rare per insert, certain overall, so the constraint is not optional. Six characters (62^6 ≈ 57 billion) would collide almost 1% of the time by then.`,
        },
        { kind: "code", lang: "sql", src: INSERT_CODE, title: "One statement for codes and aliases" },
        {
          kind: "md",
          text: "When two requests insert the same code at once, the primary key lets exactly one win. A custom alias that loses gets `409`; retrying it would only lose again.",
        },
        {
          kind: "drill",
          prompt: "Match each approach to its main cost.",
          pairs: [
            { left: "Random + unique constraint", right: "A rare retry on conflict" },
            { left: "Counter + base62", right: "Guessable, enumerable codes" },
            { left: "Hash of the URL", right: "Collisions plus a dedupe decision" },
            { left: "Custom alias", right: "`409` when taken, never a retry" },
          ],
        },
      ],
      sources: [{ url: "https://www.postgresql.org/docs/current/ddl-constraints.html", title: "PostgreSQL: unique constraints" }],
    },
    {
      title: "Deep dive: redirects and clicks, then wrap-up",
      tip: "Answer the redirect first, count later. Then say what you left out and what would bring it in.",
      blocks: [
        { kind: "md", text: "*Minutes 33–38, then the wrap-up to 43.*" },
        { kind: "flow", actors: ["Browser", "App", "Redis", "Postgres", "Queue"], steps: FLOW_REDIRECT, caption: "A redirect on a cache miss" },
        {
          kind: "md",
          text: "**Counting.** A synchronous `UPDATE` per click would put a write on every redirect, and a viral link would have a thousand transactions a second queueing on one row lock. The worker sums events per code instead:",
        },
        { kind: "code", lang: "sql", src: UPSERT_COUNTS, title: "Batched counts" },
        {
          kind: "md",
          text: `The \`EXISTS\` skips codes deleted while their clicks sat in the queue; without it, the foreign key would fail the whole batch on every redelivery. The queue delivers at least once, so a crash between the write and the acknowledgment can count a batch twice. For basic counts that's an accepted error; say so.

| Not yet | Why not now | Add it when |
|---|---|---|
| Sharding | 250 GB and 3 writes/s fit one primary | Data heads for multi-TB or writes for thousands/s |
| Multi-region, edge caching | The latency target is server-side | Global user latency becomes an NFR |
| Separate analytics store | One counter per link | Analytics needs grow: per day, country, campaign |

**Wrap-up:** walk the list. Shorten (\`POST\`, \`201\`/\`409\`), redirect (\`302\`/\`404\`/\`410\`), counts (queue, worker, \`GET /v1/links/{code}\`). Then the numbers: p99 (cache or one lookup), 99.9% (standby), 5 years (250 GB).`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "09-code-space",
      type: "quiz",
      prompt: "Codes are 7 random base62 characters (`a-z`, `A-Z`, `0-9`). You expect ~500M links in 5 years. Which statement is right?",
      options: [
        "~3.5 trillion codes; a new one collides about once per 7,000 inserts, so keep the unique constraint and retry",
        "~3.5 trillion codes; collisions are too rare to matter, so skip the unique constraint",
        "~78 billion codes; collisions get frequent by year 5, so switch to a counter that never collides",
        "~57 billion codes; at 100M links a year, 7 characters run out before the 5 years are up",
      ],
      answer: 0,
      tip: "Count the alphabet first: lowercase, uppercase and digits.",
      explain: "62^7 ≈ 3.5 × 10^12, so at 500M links a fresh code is taken with probability ~1/7,000, about 35,000 collisions over 5 years. Rare per insert, certain overall: the constraint stays and the app retries.",
    },
    {
      id: "09-redirect-status",
      type: "quiz",
      prompt: "Click counts are a core requirement. Which response should `GET /x7Kp2Qa` send?",
      options: [
        "`302 Found` with `Location`: browsers don't cache it unless told to, so every click comes back",
        "`301 Moved Permanently` with `Location`: the mapping never changes, so let browsers cache it",
        "`308 Permanent Redirect` with `Location`: like `301`, but it also keeps the request method and body",
        "`200 OK` with a small HTML page that logs the click and then redirects in JavaScript",
      ],
      answer: 0,
      explain: "`301` and `308` are cacheable by default (RFC 9110), so repeat clicks skip your server: uncounted, and still working after the link is deleted or expires. `302` keeps you in the path of every click.",
    },
    {
      id: "09-out-of-scope",
      type: "multi",
      prompt: "Your core requirements: shorten (optional alias and expiry), redirect, basic click counts. Which of these is out of scope for v1?",
      options: [
        "Changing where an existing short link points",
        "Answering `410 Gone` for an expired link",
        "Answering `409 Conflict` when an alias is taken",
        "Limiting each API key's request rate",
      ],
      answers: [0],
      explain: "Expiry, alias conflicts and abuse limits follow from the core requirements. Editing destinations was written down as out of scope; building it spends interview time on something nobody asked for, and it brings cache invalidation on every edit.",
    },
    {
      id: "09-redirect-order",
      type: "order",
      prompt: "Put a redirect on a cache miss in order.",
      steps: [
        "The browser sends `GET /x7Kp2Qa`",
        "The load balancer picks any app server",
        "Redis has no entry for `x7Kp2Qa`",
        "Postgres returns the row by primary key",
        "The app checks that `expires_at` hasn't passed",
        "The app answers `302 Found` with `Location`",
      ],
      explain: "Cache first, database on a miss, and nothing written before the response. The click event goes to the queue without holding up any of these steps.",
    },
    {
      id: "09-status-match",
      type: "match",
      prompt: "Match each response of this API to its situation.",
      pairs: [
        { left: "`201 Created`", right: "A new short link was stored" },
        { left: "`302 Found`", right: "A known code, sent on to its URL" },
        { left: "`404 Not Found`", right: "No such code" },
        { left: "`409 Conflict`", right: "The requested alias is taken" },
        { left: "`410 Gone`", right: "The link has expired" },
        { left: "`429 Too Many Requests`", right: "The API key is over its limit" },
      ],
      explain: "Every core requirement has a success code and its failure codes. `410` tells clients the link existed and won't come back, which `404` can't.",
    },
    {
      id: "09-storage-cloze",
      type: "cloze",
      prompt: "Estimate the storage.",
      text: "100M links a year at ~500 B each is about {{1}} a year, so 5 years of links fit on one Postgres node.",
      blanks: [{ answers: ["50 GB", "50GB", "50 gigabytes"] }],
      bank: ["50 GB", "5 GB", "500 GB", "5 TB"],
      explain: "10^8 × 500 B = 5 × 10^10 B = 50 GB a year, ~250 GB over 5 years. One node holds a few TB routinely, so storage gives no reason to shard.",
    },
    {
      id: "09-now-or-later",
      type: "sort",
      prompt: "Build it now, or leave it for later?",
      buckets: ["Build now", "Not yet"],
      items: [
        { text: "Unique constraint on `links.code`", bucket: 0 },
        { text: "Rate limits per API key", bucket: 0 },
        { text: "A standby with automatic failover", bucket: 0 },
        { text: "Click counting off the redirect path", bucket: 0 },
        { text: "Sharding `links` by code", bucket: 1 },
        { text: "Edge caching in several regions", bucket: 1 },
        { text: "A separate analytics database", bucket: 1 },
        { text: "An index on `links.owner_key_id`", bucket: 1 },
      ],
      explain: "Each 'now' item answers a stated requirement: uniqueness, abuse limits, 99.9%, a fast redirect. 250 GB needs no shards, the latency target is server-side, counts are one number per link, and no endpoint lists a key's links.",
    },
    { id: "09-fc-code-space", type: "flashcard", prompt: "How many 7-character base62 codes are there, roughly?", back: "3.5 trillion" },
    { id: "09-fc-storage", type: "flashcard", prompt: "Five years of links at 100M a year and ~500 B each", back: "250 GB" },
    { id: "09-fc-on-conflict", type: "flashcard", prompt: "Clause that turns a taken code into no row instead of an error", back: "`ON CONFLICT DO NOTHING`" },
    {
      id: "09-alias-race",
      type: "written",
      prompt: "Two users request the same custom alias at the same moment. What happens?",
      seconds: 180,
      keyPoints: [
        "The primary key (a unique index) on `links.code` decides; only one insert can win",
        "The second insert waits for the first transaction, then conflicts once it commits, or succeeds if it rolled back",
        "The winner gets `201`; the other gets `409 Conflict` and picks another alias, with no automatic retry",
        "A `SELECT` before the `INSERT` doesn't help: both checks can see the alias as free",
        "A client retrying its own request with the same `Idempotency-Key` gets its original `201`, not a `409`",
      ],
      model: "Both requests reach app servers and each runs `INSERT ... VALUES ('spring', ...) ON CONFLICT (code) DO NOTHING RETURNING code`. The primary key on `code` is a unique index, so Postgres lets only one of them have it. If A inserts first, B's insert waits on A's uncommitted row. When A commits, B finds the conflict and gets no row back; had A rolled back, B would have inserted. A gets `201 Created`. B gets `409 Conflict` with a problem-details body saying the alias is taken, and the user picks another. The server must not retry an alias the way it retries a random code. Checking with a `SELECT` first adds nothing: both checks can run before either insert, and both see the alias as free. One edge case: if A's response was lost and A retries with the same `Idempotency-Key`, the server replays A's `201` instead of a confusing `409`.",
      explain: "Under concurrency the constraint is the only arbiter; the API turns its verdict into `201` or `409`.",
    },
    {
      id: "09-shortener-variant",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design a link shortener for a marketing team that needs per-campaign click analytics.",
      model: `### Assumptions and scale
- **Who:** one company's marketing team. ~50 marketers create links; anyone who gets the email, ad or post clicks them. Single tenant, company SSO.
- **Scope confirmed:** campaigns with short links (optional custom alias), fast redirects, recording every click, per-campaign click stats, and changing a link's destination after launch (fixing a landing page after the email went out).
- **Links:** ~300 campaigns/year × ~100 links (one per channel or ad) ≈ 30k links/year. Tiny.
- **Clicks (reads):** ~30M/month ≈ 12/s average. Bursty: an email blast or ad launch peaks at ~1,000 redirects/s for minutes; a viral post can bring ~5k/s to one code.
- **Writes:** link creation well under 1/s. But every redirect also produces a click event, so event writes equal redirects: ~1k/s in a blast, up to ~5k/s in a viral spike. Not the usual 100:1 read:write.
- **Dashboards:** ~50 users, a few queries/s at most. Stats may lag clicks by up to 1 minute.
- **Data:** ~200 B per click event → ~6 GB/month; raw events kept 13 months (year-over-year) ≈ 80 GB plus indexes; daily rollups kept 5 years, a few GB. Links: megabytes.
- **Consistency:** codes strictly unique; a destination edit visible within seconds; stats eventually consistent but never double-counted.
- **Regions:** one region; most clicks from one country.
- **Out of scope:** conversion tracking, unique visitors, A/B routing, QR design, public sign-up, use by other companies.

### Functional requirements
- **Core:**
  1. Create a campaign and short links under it, one per channel, with an optional custom alias; UTM parameters added to the destination.
  2. Redirect \`GET /{code}\` and record each click: time, link, country, device, referrer.
  3. Per-campaign stats: clicks by day, link, country and device.
  4. Change a link's destination, or pause it.
- **Out of scope:** as listed above.

### Non-functional requirements
- Redirect p99 < 50 ms server-side; 99.9%+ (printed and emailed links can't break).
- Stats within 1 minute of the click; dashboard queries p95 < 1 s.
- ~1k redirects/s in a campaign burst, up to ~5k/s when one code goes viral.
- No double counting on retries; bots flagged by user agent.
- Raw events 13 months, rollups 5 years.

### Data model
| Table | Key columns | Notes |
|---|---|---|
| \`campaigns\` | \`id\` PK, \`name\`, \`starts_on\`, \`ends_on\` | |
| \`links\` | \`code\` PK, \`campaign_id\`, \`channel\`, \`destination_url\`, \`paused_at\` | PK keeps codes and aliases unique; index \`(campaign_id)\` |
| \`click_events\` | \`click_id\` uuid, \`clicked_at\`, \`code\`, \`campaign_id\`, \`country\`, \`device\`, \`is_bot\` | Partitioned by month; \`PRIMARY KEY (click_id, clicked_at)\`, since a partitioned table's key must include the partition column |
| \`daily_link_stats\` | PK \`(code, day, country, device)\`, \`campaign_id\`, \`clicks\` | Index \`(campaign_id, day)\`; dashboards read only this |

- **Invariant:** each click is stored once, and the rollup counts only rows that were actually inserted.

### API
- **Auth:** marketer endpoints take an SSO bearer token with a role (editor or viewer): \`401\`/\`403\`. Single tenant, so no tenant id; writes record \`created_by\`.
- **Errors:** problem details.

| Requirement | Endpoint | Success | Errors |
|---|---|---|---|
| Campaign | \`POST /v1/campaigns {name, starts_on, ends_on}\` | \`201 {id}\` | \`400\` |
| Create link | \`POST /v1/campaigns/{id}/links {destination_url, channel, alias?}\`, \`Idempotency-Key\` | \`201 {code, short_url}\` | \`400\`, \`404\`, \`409\` alias taken |
| List links | \`GET /v1/campaigns/{id}/links?cursor=&limit=50\` | \`200 {items, next_cursor}\` | \`404\` |
| Redirect | \`GET /{code}\`, public | \`302\` + \`Location\`; while paused, \`302\` to a fallback page | \`404\` unknown; per-IP \`429\` at the LB |
| Edit | \`PATCH /v1/links/{code} {destination_url?, paused?}\` | \`200\` | \`400\`, \`404\` |
| Stats | \`GET /v1/campaigns/{id}/stats?from=&to=&group_by=day\` (or link, country, device) | \`200 {rows}\` | \`400\` range over 13 months |

### High-level design
- **Components:** load balancer → stateless app servers → Redis (link cache) → Postgres primary + standby; a queue and a click worker.

1. Redirect: read \`link:{code}\` from Redis, on a miss from Postgres by key, cache 10 minutes; answer \`302\`; publish \`{click_id, code, campaign_id, ts, ip, user_agent}\` without waiting.
2. Record: the worker takes ~500 events, derives country, device and a bot flag, drops the IP, writes one transaction (deep dive 1), then acks.
3. Stats: the API reads \`daily_link_stats\` by \`(campaign_id, day)\`.
4. Edit: \`PATCH\` updates the row and deletes \`link:{code}\` from Redis. With \`302\`, no browser keeps the old destination. A paused link redirects to a fallback page rather than answering \`410\`, which can be cached as permanent and would outlive the pause.

### Deep dives
1. **Counting once despite redelivery.** The queue is at-least-once. Per batch, in one transaction: \`INSERT INTO click_events ... ON CONFLICT DO NOTHING RETURNING\` the new rows, then upsert their sums into \`daily_link_stats\`. A redelivered batch inserts nothing, so it adds nothing. 1k events/s is 2 transactions/s of 500 rows; a 5k/s spike is 10.
2. **Nothing written on the redirect.** A synchronous insert per click adds a commit to every redirect and ties redirects to database health. With the queue, redirects keep working while the worker or Postgres stalls; the queue holds hours of backlog (1 h at 1k/s ≈ 3.6M events).
3. **Fast stats.** A big campaign has ~5M clicks; aggregating raw rows per view takes seconds. The rollup reads thousands of rows for a 90-day view: well under 1 s. Raw events allow new breakdowns later; monthly partitions make retention a \`DROP TABLE\`.

### Not yet
| Left out | Trigger |
|---|---|
| Columnar analytics store | Raw events reach billions, or marketers need slicing beyond the rollup |
| Sharding | Multi-TB or thousands of writes/s after batching; today ~100 GB |
| Unique visitors | Marketing asks: add a visitor hash per event |
| Multi-tenant (\`team_id\` everywhere) | Other teams or companies get access |
| Multi-region redirects | Global clicks and a latency NFR |`,
      keyPoints: [
        "Core requirements: campaign links with optional alias, redirect, click recording, per-campaign stats, editing a link's destination",
        "Primary key on `links.code` keeps codes and aliases unique; a taken alias returns 409",
        "302 redirects, so every click is recorded and destination edits take effect",
        "Click events go through a queue to a batch worker; nothing is written on the redirect path",
        "No double counting: click_id dedupe and rollup increments in the same transaction",
        "Stats read a daily rollup indexed by campaign and day; raw events partitioned by month, kept 13 months",
        "Endpoints: create link with Idempotency-Key, GET /{code}, PATCH link, campaign stats by date range, cursor-paginated link list",
        "Keeps one Postgres (~100 GB) at ~1k–5k clicks/s peak; no analytics store or sharding yet",
      ],
      explain: "The variant changes the write side: every redirect becomes an event, so the design is about recording clicks once and serving stats from a rollup, still in one Postgres.",
    },
  ],
};

export default level;
