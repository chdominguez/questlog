import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";

// Objectives: derive entities, keys, constraints and indexes from the requirements; start with one relational
// database and justify every addition with a number; model multi-tenant SaaS data safely.

const LIBRARY_ER = `erDiagram
  MEMBER ||--o{ LOAN : borrows
  COPY ||--o{ LOAN : "is lent in"
  BOOK ||--o{ COPY : has
  MEMBER {
    bigint id PK
    text card_number UK
    text name
  }
  BOOK {
    bigint id PK
    text isbn UK
    text title
  }
  COPY {
    bigint id PK
    bigint book_id FK
    text barcode UK
  }
  LOAN {
    bigint id PK
    bigint copy_id FK
    bigint member_id FK
    timestamptz due_at
    timestamptz returned_at
  }`;

const LOANS_DDL = `CREATE TABLE loans (
  id bigint GENERATED ALWAYS
     AS IDENTITY PRIMARY KEY,
  copy_id bigint NOT NULL
     REFERENCES copies (id),
  member_id bigint NOT NULL
     REFERENCES members (id),
  loaned_at timestamptz NOT NULL
     DEFAULT now(),
  due_at timestamptz NOT NULL,
  returned_at timestamptz,
  CHECK (due_at > loaned_at)
);

-- business rule: one open loan per copy
CREATE UNIQUE INDEX loans_one_open
  ON loans (copy_id)
  WHERE returned_at IS NULL;

-- query: a member's loans, newest first
CREATE INDEX loans_by_member
  ON loans (member_id, loaned_at DESC);`;

const TENANT_DDL = `CREATE TABLE invoices (
  id bigint GENERATED ALWAYS
     AS IDENTITY PRIMARY KEY,
  tenant_id bigint NOT NULL
     REFERENCES tenants (id),
  invoice_no int NOT NULL,
  amount_cents bigint NOT NULL
     CHECK (amount_cents >= 0),
  currency char(3) NOT NULL,
  issued_at timestamptz NOT NULL,
  deleted_at timestamptz,
  UNIQUE (tenant_id, invoice_no)
);

CREATE INDEX invoices_by_tenant
  ON invoices (tenant_id, issued_at);

ALTER TABLE invoices
  ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_only ON invoices
  USING (tenant_id = current_setting(
    'app.tenant_id')::bigint);`;

const LIBRARY_MODEL = [
  "### Assumptions and scale",
  "- One public library, one building, one region; not multi-tenant.",
  "- Core use, confirmed with the interviewer: check out copies, return them, a holds queue for books that are out, and members seeing their loans.",
  "- 60k members, about 6k active a day; 20 staff desks and 4 self-checkout kiosks.",
  "- Catalog: 120k books (titles) and 300k copies (physical items with barcodes), maintained in an existing tool.",
  "- Writes: 10k checkouts, 10k returns and 2k holds a day: about 0.25/s on average, under 1/s at a 3× peak.",
  "- Reads: about 100k a day (my loans, my holds, book lookup): about 1.2/s on average, 3.5/s at peak. Read:write is about 5:1.",
  "- Data: about 3.7M loans a year; at a generous 1 KB a row, under 4 GB a year. Members, books and copies fit in 1 GB. Loan history is kept 2 years, then purged for privacy.",
  "- Consistency: strong for loans and holds; availability counts may lag a few seconds.",
  "- Expectations: desk actions feel instant (p99 under 300 ms), and the service is up whenever the library is open.",
  "- Rules: loans last 21 days; at most 10 open loans per member; one active hold per member per book; a ready hold waits 7 days.",
  "- Out of scope: fines and payments, renewals, catalog editing, e-books, inter-library loans, branches, recommendations.",
  "",
  "### Functional requirements",
  "1. Staff or a kiosk check out a copy to a member for 21 days, if the member has fewer than 10 open loans.",
  "2. Staff or a kiosk return a copy; if the book has waiting holds, the copy goes to the hold shelf for the first in line.",
  "3. Members find a book by title or author and place or cancel a hold; holds are served first come, first served.",
  "4. Members see their open loans with due dates, their holds and their history.",
  "",
  "Out of scope: as listed above; reminder emails are a small scheduled job, not a core requirement.",
  "",
  "### Non-functional requirements",
  "| NFR | Target |",
  "|---|---|",
  "| Scale | Peak under 1 write/s and 3.5 reads/s; under 4 GB a year |",
  "| Latency | Checkout and return p99 under 300 ms; my loans p99 under 500 ms |",
  "| Availability | 99.9% (about 8.8 h of downtime a year) |",
  "| Consistency | Strong for loans and holds |",
  "| Durability | No lost checkout or return: RPO under 5 min, RTO under 1 h |",
  "| Privacy and security | Members see only their own data; desk actions need a staff or kiosk role |",
  "",
  "### Data model",
  "| Table | Key columns | Constraints |",
  "|---|---|---|",
  "| members | id PK, card_number, email, status | card_number UNIQUE NOT NULL; status CHECK (active, blocked) |",
  "| books | id PK, isbn, title, author, search tsvector | isbn UNIQUE, nullable |",
  "| copies | id PK, book_id FK, barcode, status | barcode UNIQUE NOT NULL; status CHECK (in_service, lost, withdrawn) |",
  "| loans | id PK, copy_id FK, member_id FK, loaned_at, due_at, returned_at | timestamptz; CHECK (due_at > loaned_at); returned_at NULL while out |",
  "| holds | id PK, book_id FK, member_id FK, status, copy_id FK (when ready), created_at, expires_at | status CHECK (waiting, ready, fulfilled, cancelled, expired) |",
  "| idempotency_keys | caller, key, response, created_at | PK (caller, key); kept 24 h |",
  "",
  "- **Core invariant:** `CREATE UNIQUE INDEX loans_one_open ON loans (copy_id) WHERE returned_at IS NULL`. Any number of returned loans per copy, at most one open. A second checkout hits a unique violation → 409.",
  "- **Holds:** partial unique indexes on `holds (book_id, member_id) WHERE status IN ('waiting', 'ready')` (one active hold per member per book) and `holds (copy_id) WHERE status = 'ready'` (a copy waits for one hold). Queue order is `(created_at, id)`; position is counted, never stored, so a cancel needs no renumbering.",
  "- **Loan limit:** a CHECK can't count rows, so checkout locks the member row (`SELECT ... FOR UPDATE`) and counts open loans in the same transaction.",
  "- **Indexes from access patterns:** `loans (member_id, loaned_at DESC)` for my loans; `loans (due_at) WHERE returned_at IS NULL` for overdue and reminders; `holds (book_id, created_at, id) WHERE status = 'waiting'` for next in line; `holds (member_id, status)` for my holds; `copies (book_id)` for the FK and availability; GIN on `books (search)`. `loans_one_open` also finds the open loan at return.",
  "",
  "### API",
  "JSON under `/v1`; errors are RFC 9457 problem details. `member_id` comes from the member's session token, never the body. Desks and kiosks use tokens with a staff or kiosk role and identify the member by scanning their card.",
  "",
  "| Endpoint | Request | Response |",
  "|---|---|---|",
  "| `POST /v1/loans` (staff) | `copy_barcode`, `member_card`, `Idempotency-Key` | 201 `loan_id`, `due_at`; 409 on loan, reserved, limit reached or member blocked; 404 unknown copy or card |",
  "| `POST /v1/returns` (staff) | `copy_barcode`, `Idempotency-Key` | 200 `next`: `reshelve` or `hold_shelf` with `hold_id`; 409 no open loan |",
  "| `GET /v1/books?q=&cursor=` | search text | 200 `items` (`book_id`, `title`, `copies_available`), `next_cursor` |",
  "| `POST /v1/books/{id}/holds` | `Idempotency-Key` | 201 `hold_id`, `position`; 409 already holding it |",
  "| `DELETE /v1/holds/{id}` | none | 204; 404 if not the caller's |",
  "| `GET /v1/me/loans?status=open&cursor=` | none | 200 `items` (`title`, `due_at`, `returned_at`), `next_cursor` |",
  "| `GET /v1/me/holds` | none | 200 `items` (`title`, `status`, `position`) |",
  "",
  "Lists use keyset cursors on `(loaned_at, id)`, `limit` up to 100. A retry with a known `Idempotency-Key` replays the stored response instead of returning 409.",
  "",
  "### High-level design",
  "- Web and kiosk apps → load balancer → two stateless API instances → one Postgres primary with a standby in a second zone, and WAL archived to object storage for point-in-time recovery.",
  "- A scheduled worker (same codebase) expires ready holds and passes the copy on, sends due-date reminders through an email provider, and purges old loans nightly.",
  "",
  "Main paths:",
  "1. **Checkout:** begin; lock the member row, check status and open loans; if the copy has a ready hold, it must be this member's, and the hold becomes `fulfilled`; insert the loan; commit → 201. A unique violation → 409.",
  "2. **Return:** begin; `UPDATE loans SET returned_at = now() WHERE copy_id = $1 AND returned_at IS NULL`; take the oldest waiting hold for the book `FOR UPDATE SKIP LOCKED`; if found, mark it `ready` with this copy, expiring in 7 days; commit → 200 with where the copy goes.",
  "3. **Place a hold:** insert a `waiting` hold; a duplicate hits the partial unique index → 409.",
  "4. **My loans:** one query on `(member_id, loaned_at DESC)` with a keyset cursor.",
  "",
  "### Deep dives",
  "1. **No double loans.** The partial unique index is the single source of truth. `UNIQUE (copy_id)` would block every later loan; an app-side check races with a concurrent checkout; an `on_loan` flag on copies can drift.",
  "2. **Holds queue.** FIFO by `(created_at, id)`. `FOR UPDATE SKIP LOCKED` sends two copies returned at the same moment to the first two holds, not both to the first. Expiry reuses the same assignment step, so a copy never idles while someone waits.",
  "3. **Failures.** The standby takes over within a minute or two; kiosks say \"please see the desk\". Retries reuse their idempotency key, so nothing is lent or returned twice. Point-in-time recovery covers a bad deploy.",
  "",
  "### Not yet",
  "- **Read replica or cache:** peak is 3.5 reads/s. Add one when reports slow the primary or reads reach thousands per second.",
  "- **Search engine:** Postgres full-text search covers title and author. Add one for typo tolerance, facets or tuned ranking.",
  "- **Partitioning:** under 4 GB a year, purged after 2 years. Partition `loans` by month only at hundreds of millions of rows.",
  "- **Message queue:** the worker reads due rows from Postgres. Add one when notification volume or a slow email provider delays it.",
  "- **Multi-tenancy:** as a product for many libraries, add `library_id` to every table and lead every index with it.",
].join("\n");

const level: Level = {
  id: "04-data-model",
  order: 4,
  title: "Data model",
  theory: [
    {
      title: "Entities from requirements",
      tip: "Nouns become tables. A relationship with its own dates becomes a table too.",
      blocks: [
        {
          kind: "md",
          text: `Underline the nouns in the core requirements: most of them are entities. "Members borrow copies of books" gives member, book, copy and loan. A **book** is the title; a **copy** is the physical item with a barcode. Loans point at copies, because you lend one specific item.

- **1:N** puts the foreign key on the many side: each copy stores its \`book_id\`.
- **N:M** needs a join table: books and authors meet in \`book_authors (book_id, author_id)\`.
- **A relationship with its own data is an entity.** Borrowing has a due date and a return date, so it's a \`loans\` table, not a column on copies.
- **Model only what the core requirements need.** No publishers, genres or shelves until a requirement asks for them.`,
        },
        { kind: "mermaid", src: LIBRARY_ER, caption: "A library's core: books are titles, copies are what you lend" },
      ],
    },
    {
      title: "Keys, constraints and indexes",
      tip: "Constraints are rules the database enforces even when your code has a bug.",
      blocks: [
        {
          kind: "md",
          text: `- **Surrogate primary keys**, never business data. \`bigint GENERATED ALWAYS AS IDENTITY\` is compact and ordered. UUIDv7 fits when clients or other services create IDs, or when you don't want guessable sequential IDs. It's time-ordered, so inserts stay at the end of the index, unlike random UUIDv4. Postgres 18 has \`uuidv7()\` built in; on older versions, generate it in the app.
- **Foreign keys and NOT NULL** reject orphans and missing data, whatever the code does.
- **UNIQUE and CHECK encode business rules.** One open loan per copy is a partial unique index; a due date after the loan date is a CHECK.
- **Rules that count rows need a lock.** A CHECK sees one row, so "at most 10 open loans" runs in a transaction: lock the member row with \`SELECT ... FOR UPDATE\`, count the open loans, insert, commit. Two checkouts for the same member then run one after the other.`,
        },
        {
          kind: "code", lang: "sql", title: "loans",
          src: LOANS_DDL, highlight: hl(LOANS_DDL, "CHECK (due_at", "CREATE UNIQUE INDEX", "WHERE returned_at IS NULL", "(member_id, loaned_at DESC)"),
        },
        {
          kind: "md",
          text: `**Indexes come from queries, not from tables.** Put equality columns first, then the range or sort column: \`WHERE member_id = $1 ORDER BY loaned_at DESC\` gets \`(member_id, loaned_at DESC)\`, so Postgres jumps to one member and reads the rows already in order. If a hot query reads only a few columns, add the rest with \`INCLUDE\` to make the index covering, and Postgres can answer from the index alone.

A foreign key gets no index on the referencing column; Postgres only requires one on the referenced key. Index the FK columns you join or filter on. Every index costs disk and slows every insert and update, so each one needs a query that uses it.`,
        },
      ],
      sources: [
        { url: "https://www.postgresql.org/docs/current/ddl-constraints.html", title: "PostgreSQL: Constraints" },
        { url: "https://www.postgresql.org/docs/current/indexes-multicolumn.html", title: "PostgreSQL: Multicolumn indexes" },
        { url: "https://www.postgresql.org/docs/current/explicit-locking.html", title: "PostgreSQL: Explicit locking" },
      ],
    },
    {
      title: "Start with one relational database",
      tip: "Every extra database is one more thing to back up, secure, monitor and keep consistent.",
      blocks: [
        {
          kind: "md",
          text: `One Postgres gives you, in one place:
- transactions across rows and tables;
- constraints: foreign keys, UNIQUE, CHECK, exclusion constraints;
- joins and secondary indexes, including for queries you haven't thought of yet;
- \`jsonb\` columns for flexible attributes, and built-in full-text search;
- headroom: thousands to low tens of thousands of simple reads/s, low thousands of writes/s sustained, and a few TB on one primary. With replicas and a cache, reads go into the hundreds of thousands per second.

Another store earns its place when a requirement needs something the relational database does badly:

| Need | Default | Another store fits when |
|---|---|---|
| Records, relationships, business rules | Postgres | Hardly ever; grow it with replicas, then partitions |
| Flexible attributes | A \`jsonb\` column | Rarely; \`jsonb\` covers most cases |
| Lookups by key | Postgres, then a cache | Extreme scale with simple access by key: a key-value store |
| Time-series or event writes | Postgres, partitioned by time | Sustained writes far past one primary: a wide-column store |
| Text search | Postgres full-text search | Relevance tuning, typo tolerance, facets: a search engine |
| Images, video, files | Object storage, with the key in Postgres | From day one: blobs never go in rows |`,
        },
        {
          kind: "drill",
          prompt: "Match each need to the store that fits it.",
          pairs: [
            { left: "Orders, payments, bookings", right: "Relational database" },
            { left: "Photos and PDFs", right: "Object storage" },
            { left: "Relevance-ranked search with typo tolerance", right: "Search engine" },
            { left: "Huge sustained time-series writes", right: "Wide-column store" },
            { left: "Simple key lookups at extreme scale", right: "Key-value store" },
            { left: "Flexible per-customer attributes", right: "A jsonb column" },
          ],
        },
      ],
    },
    {
      title: "Complexity needs a number",
      tip: "Name the number that would make you add it. If you can't, don't draw it.",
      blocks: [
        {
          kind: "md",
          text: `Each addition fixes one specific problem. Name the problem's number before you draw the box.

| Addition | Add it when | Not a reason |
|---|---|---|
| Sharding | Sustained writes beyond one primary (several thousand/s) or multi-TB data, after indexes, a bigger instance and replicas | "It might grow" |
| Read replicas | Read load near one node's limit, or reports slowing the primary | Slow writes |
| Cache | Hot reads miss a latency target, or read load is high | Every query, by default |
| Queue | Slow or async work: email, video encoding, third-party calls | "Decoupling" at 200 QPS |
| Event sourcing | The audit history is the source of truth, as in a ledger | "We might want history": use an audit table |
| A database per service | Many teams that must deploy independently | One team, one app |

How to say it: "One Postgres handles this with room to spare. If writes pass a few thousand per second, I'd partition by \`tenant_id\`." Naming the trigger shows you know the next step; not drawing it yet shows judgment.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "04-p-index-first",
            type: "quiz",
            prompt: "At 200 QPS, one list endpoint misses its 200 ms p99 target. What do you do first?",
            options: [
              "Check the query plan and add the index the query needs",
              "Put a Redis cache in front of the endpoint",
              "Add a read replica for the list query",
              "Shard the table by tenant",
            ],
            answer: 0,
            explain: "At 200 QPS the database isn't out of capacity; the query is doing too much work, and an index fixes that. A cache would hide the cause and add invalidation to every write.",
          },
        },
      ],
    },
    {
      title: "Multi-tenant SaaS data",
      tip: "The tenant comes from the token, and `tenant_id` leads every index.",
      blocks: [
        {
          kind: "md",
          text: `Most B2B apps keep every tenant in one database, separated by a column:
- **\`tenant_id\` on every tenant-owned row**, NOT NULL, leading every composite index.
- **Uniqueness is per tenant.** \`UNIQUE (tenant_id, email)\`, because two companies can each have a user \`ana@example.com\`.
- **Every query is scoped**, by a data layer that always adds \`tenant_id = $1\`, or by Postgres row-level security as a backstop. The tenant comes from the auth token, never from the request.
- **Money** is integer cents (\`bigint\`) or \`NUMERIC\`, never float: in binary floating point, 0.1 + 0.2 isn't 0.3.
- **Timestamps** are \`timestamptz\`, stored in UTC. Keep the IANA time zone (\`Europe/Madrid\`) for user-facing schedules.
- **Delete on purpose.** A soft delete (\`deleted_at\`) allows undo, but every query and unique index must skip deleted rows. Hard delete is for erasure requests. An append-only audit table records who changed what.`,
        },
        {
          kind: "code", lang: "sql", title: "invoices",
          src: TENANT_DDL,
          highlight: hl(TENANT_DDL, "tenant_id bigint NOT NULL", "amount_cents bigint", "UNIQUE (tenant_id, invoice_no)", "(tenant_id, issued_at)", "USING (tenant_id"),
        },
        {
          kind: "md",
          text: "With row-level security, the app sets the tenant per transaction (`SELECT set_config('app.tenant_id', $1, true)`) and connects as a role that doesn't own the table: owners bypass policies unless the table also has `FORCE ROW LEVEL SECURITY`.",
        },
        {
          kind: "practice",
          challenge: {
            id: "04-p-tenant-source",
            type: "quiz",
            prompt: "Where should `GET /v1/invoices` get the tenant from?",
            options: [
              "The authenticated token or session",
              "A `tenant_id` query parameter",
              "An `X-Tenant-Id` header set by the client",
              "The subdomain alone, without checking the user belongs to it",
            ],
            answer: 0,
            explain: "Anything the client sends, the client can change. The token is issued and signed by your auth system, so it's the source you can trust; the others let one customer read another's invoices by editing a value.",
          },
        },
      ],
      sources: [
        { url: "https://www.postgresql.org/docs/current/ddl-rowsecurity.html", title: "PostgreSQL: Row security policies" },
        { url: "https://www.postgresql.org/docs/current/datatype-numeric.html", title: "PostgreSQL: Numeric types" },
      ],
    },
  ],
  challenges: [
    {
      id: "04-bug-float",
      type: "bug",
      tip: "Think about what the app adds up.",
      prompt: "This table records card payments in a multi-tenant billing app. Which line is wrong?",
      lang: "sql",
      lines: [
        "CREATE TABLE payments (",
        "  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,",
        "  tenant_id bigint NOT NULL REFERENCES tenants (id),",
        "  invoice_id bigint NOT NULL REFERENCES invoices (id),",
        "  amount FLOAT NOT NULL,",
        "  currency char(3) NOT NULL,",
        "  paid_at timestamptz NOT NULL DEFAULT now()",
        ");",
      ],
      answer: 4,
      explain: "`FLOAT` is binary floating point: 0.1 + 0.2 isn't 0.3, and rounding errors pile up across totals and refunds. Store integer cents (`amount_cents bigint`) or `NUMERIC(12, 2)`.",
    },
    {
      id: "04-sort-justified",
      type: "sort",
      prompt: "A B2B invoicing app runs at about 200 QPS with 300 GB of data. Sort each proposal.",
      buckets: ["Justified now", "Premature"],
      items: [
        { text: "A composite index on `(tenant_id, created_at)` for the main list", bucket: 0 },
        { text: "`UNIQUE (tenant_id, email)` on users", bucket: 0 },
        { text: "Daily backups with point-in-time recovery", bucket: 0 },
        { text: "Object storage for invoice PDFs, with keys in Postgres", bucket: 0 },
        { text: "Sharding by `tenant_id` across 8 databases", bucket: 1 },
        { text: "Kafka between the API and the database", bucket: 1 },
        { text: "Event sourcing for every table", bucket: 1 },
        { text: "MongoDB next to Postgres for flexible settings", bucket: 1 },
        { text: "A Redis cache in front of every query", bucket: 1 },
      ],
      explain: "Indexes, constraints, backups and object storage serve requirements at any scale. At 200 QPS and 300 GB one Postgres has room to spare, so shards, Kafka, event sourcing, a second database and a blanket cache add failure modes with no number behind them.",
    },
    {
      id: "04-match-relationships",
      type: "match",
      prompt: "Match each relationship to the schema pattern that stores it.",
      pairs: [
        { left: "Books and authors, many to many", right: "A join table with a composite primary key" },
        { left: "A member borrows a copy, with due and return dates", right: "A loans table with its own columns" },
        { left: "A user and their one profile", right: "A foreign key with a UNIQUE constraint" },
        { left: "Folders inside folders", right: "A parent_id that references the same table" },
      ],
      explain: "N:M needs a table of pairs, and a relationship with its own data becomes an entity. 1:1 is a foreign key that may appear only once, and a hierarchy points at its own table.",
    },
    {
      id: "04-index-order",
      type: "quiz",
      prompt: "The hottest query is `SELECT ... FROM orders WHERE tenant_id = $1 AND status = $2 ORDER BY created_at DESC LIMIT 20`. Which index serves it best?",
      options: [
        "`(tenant_id, status, created_at DESC)`",
        "`(created_at DESC, tenant_id, status)`",
        "Three single-column indexes on `tenant_id`, `status` and `created_at`",
        "`(tenant_id)` alone",
      ],
      answer: 0,
      explain: "Equality columns first, then the sort column: Postgres jumps to one tenant's orders with that status, reads them already in `created_at` order and stops after 20. With `created_at` first it walks every tenant's rows in time order and filters; separate indexes can be combined, but the matches still have to be fetched and sorted.",
    },
    {
      id: "04-fk-side",
      type: "quiz",
      tip: "Which side has exactly one value to store?",
      prompt: "One customer has many orders. Where does the foreign key go?",
      options: [
        "`orders.customer_id`, on the many side",
        "`customers.order_id`, on the one side",
        "A `customer_orders` join table",
        "An array of order ids on `customers`",
      ],
      answer: 0,
      explain: "Each order belongs to exactly one customer, so each order row stores that one id. A column on customers could hold only one order, and a join table is for many-to-many.",
    },
    {
      id: "04-double-loan",
      type: "multi",
      prompt: "`loans` has `copy_id`, `member_id`, `loaned_at` and `returned_at` (NULL while the book is out). Which of these stop a copy from being on two loans at once, without blocking later loans of it?",
      options: [
        "`CREATE UNIQUE INDEX ON loans (copy_id) WHERE returned_at IS NULL`",
        "An exclusion constraint on `copy_id` and the loan's time range (needs `btree_gist`)",
        "`UNIQUE (copy_id)` on loans",
        "`UNIQUE (member_id, copy_id)` on loans",
        "`CHECK (returned_at IS NULL OR returned_at > loaned_at)`",
        "Checking for an open loan in the app before the INSERT",
      ],
      answers: [0, 1],
      explain: "The partial unique index allows any number of returned loans but one open loan per copy, and an exclusion constraint does the same with overlapping time ranges. `UNIQUE (copy_id)` blocks every loan after the first, the member pair doesn't stop a second member, a CHECK sees one row at a time, and an app-side check races with a concurrent checkout.",
    },
    {
      id: "04-order-checkout",
      type: "order",
      prompt: "A member may have at most 10 open loans. Put the checkout transaction in order.",
      steps: [
        "`BEGIN`",
        "Lock the member row with `SELECT ... FOR UPDATE`",
        "Count the member's open loans and check the limit",
        "Insert the loan; the partial unique index guards the copy",
        "`COMMIT` and answer `201 Created`",
      ],
      explain: "The lock must come before the count, or two kiosks can both count 9 open loans and both insert, leaving the member with 11. The insert comes after the check, and the unique index still rejects a copy that's already out.",
    },
    {
      id: "04-cloze-money",
      type: "cloze",
      prompt: "Fill in the type.",
      text: "Store an amount of money as {{1}} or `NUMERIC`, never as a float.",
      blanks: [{ answers: ["integer cents", "cents", "integer minor units", "minor units"] }],
      bank: ["integer cents", "double precision", "real", "text"],
      explain: "Integers and `NUMERIC` are exact. `real` and `double precision` are binary floating point and round, and text can't be summed or checked by the database.",
    },
    {
      id: "04-tf-fk-index",
      type: "multi",
      style: "truefalse",
      prompt: "True or false: in Postgres, declaring a foreign key on `loans.copy_id` also creates an index on that column.",
      options: ["True", "False"],
      answers: [1],
      explain: "Postgres requires a unique index on the referenced key, but it doesn't index the referencing column. Add one if you join or filter on it, or if parent rows get deleted, since each delete must find the child rows.",
    },
    {
      id: "04-fc-tenant-lead",
      type: "flashcard",
      prompt: "The column that leads every composite index in a multi-tenant table",
      back: "`tenant_id`",
    },
    {
      id: "04-fc-timestamptz",
      type: "flashcard",
      prompt: "The Postgres type for a point in time",
      back: "`timestamptz`",
    },
    {
      id: "04-fc-index-cost",
      type: "flashcard",
      prompt: "What every extra index costs you on each insert",
      back: "Slower writes",
    },
    {
      id: "04-written-stores",
      type: "written",
      prompt: "A teammate proposes MongoDB, Cassandra and Redis for a 500-user internal expense app. Respond.",
      seconds: 180,
      model: "I'd push back and start with one Postgres. 500 users filing expenses is a few thousand requests a day, well under 10 per second even at month-end, and a few GB of data over years. Expenses are relational and rule-heavy: reports, line items, approvers and policies. They need transactions for approvals, foreign keys, constraints such as a positive amount in integer cents, and joins for finance reports, which is exactly what Postgres does well. Three stores mean three systems to run, back up, secure and keep consistent, with no requirement that needs them. Receipt images go to object storage, with the key in Postgres. I'd add a store when a number calls for it: Redis if a hot read misses its latency target, a search engine if Postgres full-text search stops being enough. Cassandra fits huge sustained write volumes, which this app will never have.",
      keyPoints: [
        "One Postgres fits: 500 users is well under 10 req/s and a few GB of data",
        "The data is relational: transactions, foreign keys, constraints, joins; money in integer cents",
        "Each extra store adds operations, backups, security and consistency work with no requirement behind it",
        "Names the trigger for each later addition (cache for latency, search engine for relevance); receipts in object storage",
      ],
      explain: "This is the over-built data layer in miniature: three stores for a load one database handles easily. Pushing back with numbers, and naming when each store would earn its place, is the senior answer.",
    },
    {
      id: "04-library-erd",
      type: "written",
      board: true,
      seconds: 900,
      tip: "Start from the nouns in the requirements, then ask which rule must never break.",
      prompt: "Draw the data model for a library's book loans.",
      model: LIBRARY_MODEL,
      keyPoints: [
        "Core requirements: check out a copy, return it, a first-come-first-served holds queue, and members seeing their loans",
        "Separates books (titles) from copies (physical items); loans reference copies, holds reference books",
        "One open loan per copy, enforced by a partial unique index on loans(copy_id) WHERE returned_at IS NULL; a second checkout gets 409",
        "Holds: FIFO by created_at, assigned at return in the same transaction (FOR UPDATE SKIP LOCKED); one active hold per member per book",
        "Indexes from access patterns: loans(member_id, loaned_at), open loans by due_at, waiting holds by (book_id, created_at)",
        "Endpoints: POST /loans and POST /returns with idempotency keys, POST /books/{id}/holds, GET /me/loans with cursor pagination; member from the token",
        "Components: stateless API, one Postgres primary with a standby and point-in-time recovery, a scheduled worker for hold expiry and reminders",
        "Keeps one Postgres at a few requests per second and a few GB a year; no cache, replicas, search engine or sharding",
      ],
      explain: "The data model is where requirements become rules the database enforces. Splitting books from copies and putting the no-double-loan rule in a partial unique index makes the core invariant impossible to break, at a scale one Postgres handles easily.",
    },
  ],
};

export default level;
