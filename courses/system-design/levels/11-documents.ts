import type { FlowStep, Level } from "questie/authoring";
import { hl } from "questie/authoring";

// Objectives: walk a multi-tenant document portal end to end in an interview, with bytes in object storage behind signed URLs, permissions in Postgres, scans before downloads and a 7-year audit trail.

const DDL = `CREATE TABLE documents (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  firm_id            bigint NOT NULL REFERENCES firms(id),
  workspace_id       bigint NOT NULL REFERENCES workspaces(id),
  folder_id          bigint REFERENCES folders(id),       -- NULL: workspace root
  name               text   NOT NULL,
  current_version_id bigint                               -- newest version that passed the scan
);
CREATE INDEX ON documents (workspace_id, folder_id, id);

CREATE TABLE document_versions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id bigint NOT NULL REFERENCES documents(id),
  storage_key text   NOT NULL UNIQUE,     -- firms/{firm_id}/{uuid}
  size        bigint NOT NULL,
  sha256      bytea,                      -- set by the scan worker
  status      text   NOT NULL CHECK (status IN ('pending', 'ready', 'infected')),
  uploaded_at timestamptz,                -- set by complete; NULL: bytes never confirmed
  uploaded_by bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE share_links (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash  bytea  NOT NULL UNIQUE,     -- SHA-256 of the token; the token is never stored
  document_id bigint NOT NULL REFERENCES documents(id),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);`;

const HLD = `flowchart LR
  U[Browser] --> LB[Load balancer]
  LB --> API[API servers, stateless]
  API --> PG[("Postgres: metadata, permissions, audit")]
  PG -. replication .-> SB[(Standby)]
  U -- "signed PUT and GET" --> OS[("Object storage, per-firm prefix")]
  API -- "scan job" --> J[[Job queue]]
  J --> W[Scan and preview workers]
  W -- "read file, write preview" --> OS
  W -- "ready or infected" --> PG`;

const FLOW_UPLOAD: FlowStep[] = [
  {
    from: "Browser", to: "API", label: "create the document", lang: "http",
    data: `POST /v1/workspaces/42/documents HTTP/1.1
Authorization: Bearer <session>
Idempotency-Key: 5f1c0d7e-2b44-4e0a-9a51-0c3f1e7b2a90
Content-Type: application/json

{ "name": "2026-tax-return.pdf", "folder_id": 7, "size": 734003200 }`,
    note: "The API checks that the caller belongs to workspace 42 in their own firm, and that `size` is at most 1 GB.",
  },
  {
    from: "API", to: "Postgres", label: "insert a pending version", lang: "sql",
    data: `BEGIN;
INSERT INTO documents (...) VALUES (...) RETURNING id;                       -- 981
INSERT INTO document_versions (..., status) VALUES (..., 'pending') RETURNING id;  -- 1204
COMMIT;`,
  },
  {
    from: "API", to: "Browser", label: "201 Created",
    data: `{ "document_id": 981, "version_id": 1204,
  "upload": { "part_size": 104857600,
              "part_urls": ["https://storage.example/firms/12/7f3c…?partNumber=1&uploadId=…&X-Amz-Signature=…", "…"] } }`,
    note: "Seven parts of 100 MB. Each URL is signed for this one key and expires in an hour.",
  },
  {
    from: "Browser", to: "Object storage", label: "PUT parts 1 to 7", lang: "http",
    data: `PUT /firms/12/7f3c…?partNumber=1&uploadId=…&X-Amz-Signature=… HTTP/1.1
Content-Length: 104857600

HTTP/1.1 200 OK
ETag: "a54c…"`,
    note: "The bytes never touch the API. A failed part is retried on its own.",
  },
  {
    from: "Browser", to: "API", label: "complete", lang: "http",
    data: `POST /v1/documents/981/versions/1204/complete HTTP/1.1
Content-Type: application/json

{ "parts": [{ "n": 1, "etag": "a54c…" }, …] }`,
  },
  {
    from: "API", to: "Browser", label: "202 Accepted", lang: "http",
    data: `HTTP/1.1 202 Accepted
Content-Type: application/json

{ "version_id": 1204, "status": "pending" }`,
    note: "The API finished the multipart upload and checked the stored size, then in one transaction set `uploaded_at` and queued a scan job. Accepted for processing, not done.",
  },
  {
    from: "Worker", to: "Object storage", label: "read and scan", lang: "text",
    data: `GET firms/12/7f3c…   734003200 bytes
scan: clean   sha256: 9f2b…   preview: 3 pages`,
    note: "One pass over the file: malware scan, SHA-256 and a preview.",
  },
  {
    from: "Worker", to: "Postgres", label: "mark ready", lang: "sql",
    data: `UPDATE document_versions SET status = 'ready', sha256 = $1 WHERE id = 1204;
UPDATE documents SET current_version_id = 1204 WHERE id = 981;`,
    note: "Only now does the document point at the new version. Clients never see a pending or infected file.",
  },
];

const AUDIT = `CREATE TABLE audit_events (
  event_id     uuid NOT NULL DEFAULT gen_random_uuid(),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  firm_id      bigint NOT NULL,
  workspace_id bigint NOT NULL,
  actor_id     bigint,                -- NULL for a share-link visitor
  action       text   NOT NULL,       -- view, download, upload, share, revoke, role_change
  document_id  bigint,
  version_id   bigint,
  ip           inet,
  PRIMARY KEY (event_id, occurred_at) -- must include the partition key
) PARTITION BY RANGE (occurred_at);

CREATE TABLE audit_events_2027_03 PARTITION OF audit_events
  FOR VALUES FROM ('2027-03-01') TO ('2027-04-01');
CREATE INDEX ON audit_events (workspace_id, occurred_at);
REVOKE UPDATE, DELETE ON audit_events FROM app;  -- partitions have their own grants: give app none`;

const level: Level = {
  id: "11-documents",
  order: 11,
  title: "Document sharing",
  theory: [
    {
      title: "Requirements and numbers",
      tip: "Bytes and metadata have different numbers. Size them separately and they land in different stores.",
      blocks: [
        {
          kind: "md",
          text: `*Minutes 0–5 of 45.* Firms share documents with their clients through a portal. Each firm is a tenant.

**Core requirements:**
1. Staff upload documents into a client's workspace, in folders.
2. Clients view and download them, and upload back.
3. Permissions per workspace (staff roles, client users), plus share links that expire.
4. Version history.
5. An audit trail of views and downloads.

**Out of scope:** in-browser editing, e-signature, full-text search over contents.

| Number | Ballpark | What it decides |
|---|---|---|
| Uploads | 2M/month ≈ **0.8/s**, ~4/s at peak (×5) | API writes are tiny |
| Downloads | 10× uploads: ~8/s, ~40/s at peak, **~40 TB/month** | Bytes can't flow through app servers |
| File size | 2 MB average, 1 GB max | Direct uploads in resumable parts |
| Blobs | ~4 TB/month ≈ **48 TB/year** | Object storage, never the database |
| Metadata | ~2 GB/month | One Postgres for years |
| Audit | ~40M events/month (downloads, views, uploads) ≈ 10 GB/month | The largest table: under 1 TB in 7 years, partitioned by month |
| Isolation, encryption | strict per firm; encrypted at rest | \`firm_id\` in every query and storage key |
| Availability | 99.9% | A standby with failover; storage is replicated |`,
        },
        {
          kind: "practice",
          challenge: {
            id: "11-p-egress",
            type: "quiz",
            prompt: "Downloads are 20M a month at 2 MB each. About how much is that per second, on average?",
            options: ["About 15 MB/s", "About 1.5 MB/s", "About 150 MB/s", "About 1.5 GB/s"],
            answer: 0,
            explain: "20M × 2 MB = 40 TB a month; over ~2.6M seconds that's ~15 MB/s, several times more at peak, and one 1 GB file holds a connection for minutes. That traffic belongs between the browser and object storage.",
          },
        },
      ],
    },
    {
      title: "Entities and API",
      tip: "Every requirement gets an endpoint, including the dull ones: folders, members, new versions, revoking a link.",
      blocks: [
        { kind: "md", text: "*Minutes 5–13: entities, then the API.*" },
        { kind: "code", lang: "sql", src: DDL, title: "Documents, versions, share links", highlight: hl(DDL, "storage_key", "status      text", "token_hash") },
        {
          kind: "md",
          text: `Also \`firms\`, \`users\`, \`workspaces\`, \`folders\`, and \`workspace_members(workspace_id, user_id, role)\` with role \`admin\`, \`staff\` or \`client\`. \`firm_id\` sits on \`documents\` too, so every query can filter on it directly.

| Requirement | Endpoint | Success | Errors |
|---|---|---|---|
| Folders | \`POST /v1/workspaces/{id}/folders\` \`{name, parent_id?}\` | \`201\` | \`409\` name exists |
| Upload | \`POST /v1/workspaces/{id}/documents\` \`{name, folder_id, size}\` | \`201\` \`{document_id, version_id, upload}\` | \`422\` over 1 GB |
| New version | \`POST /v1/documents/{id}/versions\` \`{size}\` | \`201\` \`{version_id, upload}\` | \`404\` |
| Finish upload | \`POST /v1/documents/{id}/versions/{vid}/complete\` | \`202\`, still \`pending\` | \`422\` size mismatch |
| Browse | \`GET /v1/workspaces/{id}/documents?folder_id=&cursor=\` | \`200\` \`{items, next_cursor}\` | \`403\` |
| View, download | \`GET /v1/documents/{id}/download\` (\`?inline=true\` to view) | \`302\` to a 5-minute signed \`GET\` | \`409\` not scanned yet |
| History | \`GET /v1/documents/{id}/versions\` | \`200\` | \`404\` |
| Members | \`PUT /v1/workspaces/{id}/members/{user_id}\` \`{role}\`, and \`DELETE\` | \`200\`, \`204\` | \`403\` |
| Share | \`POST /v1/documents/{id}/share-links\` \`{expires_at}\` | \`201\` \`{id, url}\`, shown once | \`422\` over 30 days |
| Revoke | \`DELETE /v1/share-links/{id}\` | \`204\` | \`404\` |
| Open a link | \`GET /s/{token}\`, public | \`302\` to a signed \`GET\` | \`404\`, \`410\` expired or revoked |
| Audit | \`GET /v1/workspaces/{id}/audit?cursor=\` | \`200\` \`{items, next_cursor}\` | \`403\` |

- **Tenant and user** come from the session token. Each handler loads the caller's role in the workspace; queries also filter on the token's \`firm_id\`, so another firm's document is a \`404\`.
- **Retries:** creates take an \`Idempotency-Key\`; \`PUT\` and \`DELETE\` are idempotent already.
- **\`upload\`** is one signed \`PUT\` URL, or for big files a multipart upload with a signed URL per part.`,
        },
      ],
      sources: [
        { url: "https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html", title: "Amazon S3: pre-signed URLs" },
        { url: "https://www.rfc-editor.org/rfc/rfc9110", title: "RFC 9110: HTTP Semantics (202, 302, 410)" },
      ],
    },
    {
      title: "High-level design",
      tip: "The API decides who may touch which bytes. Object storage moves them.",
      blocks: [
        { kind: "mermaid", src: HLD, caption: "The API signs; bytes go straight between the browser and storage" },
        {
          kind: "md",
          text: `*Minutes 13–28.*
1. **Upload:** the API checks the role, creates a \`pending\` version and returns signed upload URLs; the bytes go straight to object storage.
2. **Process:** \`complete\` queues a job; a worker scans the file, hashes it, renders a preview and marks the version \`ready\` or \`infected\`.
3. **Download:** the API checks permission, writes an audit event, and answers \`302\` to a signed \`GET\` that expires in 5 minutes.

| Box | Earned by |
|---|---|
| Object storage | 48 TB/year of files; serves 40 TB/month of downloads without the API |
| Postgres + standby | Metadata, permissions and audit: what you query and constrain; 99.9% |
| Job queue + workers | Scanning a 1 GB file can take a minute or more; it can't run inside a request |

At ~4 uploads/s the job queue can be a \`jobs\` table claimed with \`FOR UPDATE SKIP LOCKED\`, inserted in the same transaction that records the finished upload, so no job is lost or orphaned. A managed queue is fine too. Kafka has no number to justify it here.`,
        },
      ],
      sources: [{ url: "https://microservices.io/patterns/data/transactional-outbox.html", title: "Pattern: transactional outbox" }],
    },
    {
      title: "Deep dive: uploads",
      tip: "Nothing is downloadable until it's complete and clean. Pending means invisible.",
      blocks: [
        { kind: "md", text: "*Minutes 28–33.* A staff member uploads a 700 MB file." },
        { kind: "flow", actors: ["Browser", "API", "Postgres", "Object storage", "Worker"], steps: FLOW_UPLOAD, caption: "A large upload, from create to ready" },
        {
          kind: "md",
          text: `- **Cleanup.** Some uploads never finish. A bucket lifecycle rule aborts incomplete multipart uploads after 1 day. Lifecycle rules see prefixes, tags and age, not your \`status\` column, so a sweeper job also deletes versions that never reached \`complete\` (\`uploaded_at IS NULL\`) after 24 h, object included. A finished upload waiting on a slow scanner is never swept.
- **Integrity.** Storage checks each part against its checksum; the worker records the whole file's SHA-256, which clients can use to verify a download.
- **Why parts.** A single signed \`PUT\` handles 1 GB too, but a dropped connection at 900 MB starts over. Parts retry alone and upload in parallel.
- **Encryption at rest.** Server-side encryption with a managed key on the bucket, encrypted Postgres volumes, TLS in transit.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "11-p-orphans",
            type: "quiz",
            prompt: "A client uploads half a file, then closes the laptop for good. What cleans up?",
            options: [
              "A bucket rule that aborts incomplete multipart uploads, plus a sweeper for versions that never reached `complete` after 24 h",
              "A lifecycle rule alone, set to delete every object whose version row is still `pending` after a day",
              "The scan worker, which notices the object never arrived and deletes the version row and its parts",
              "Nothing: storage discards unfinished multipart uploads by itself after a few hours",
            ],
            answer: 0,
            explain: "Lifecycle rules can't read your database, so they handle the storage side and a sweeper handles the rows. The sweeper keys on `uploaded_at`, not on `pending`, so a file waiting on a slow scan survives.",
          },
        },
      ],
    },
    {
      title: "Deep dive: permissions and audit, then wrap-up",
      tip: "Check permission when you sign the URL. After that, the URL is the permission, so keep it short-lived.",
      blocks: [
        {
          kind: "md",
          text: `*Minutes 33–38, then the wrap-up to 43.*

**Permissions.** The token gives \`firm_id\` and \`user_id\`; \`workspace_members\` gives the role. Every query also filters on \`firm_id\`, and a row-level security policy on \`firm_id\` is a cheap backstop for a forgotten filter.

| Role | Upload | View, download | Share links | Members | Audit |
|---|---|---|---|---|---|
| Admin | yes | yes | yes | yes | yes |
| Staff | yes | yes | yes | no | yes |
| Client | yes | yes | no | no | no |

A signed URL is a bearer token. Storage checks its signature and expiry, not your database, so the API checks permission right before signing, signs for one key and one method, and sets 5 minutes. Revoking access stops new URLs; one already issued works until it expires.

**Share links.** 32 random bytes in the URL; the database keeps only their SHA-256, so a leaked backup holds no working links. Opening a link checks \`expires_at\` and \`revoked_at\`, writes an audit event and redirects to a signed URL.`,
        },
        { kind: "code", lang: "sql", src: AUDIT, title: "Append-only audit, one partition per month", highlight: hl(AUDIT, "PRIMARY KEY (event_id, occurred_at)", "PARTITION BY RANGE", "REVOKE") },
        {
          kind: "md",
          text: `The audit row is written before the \`302\`, so it records that a download was granted: the last step the API sees. At ~10 GB a month it's the largest table, under 1 TB in 7 years. Retention drops the oldest partition, run by a maintenance role, instead of deleting rows.

| Not yet | Add it when |
|---|---|
| A search engine | Full-text search over contents becomes a requirement; names are searched in Postgres until then |
| Per-firm databases or buckets | A contract demands physical separation |
| Multi-region | Data residency becomes a requirement: one deployment per region, each firm pinned to one |
| Archiving old audit partitions | Audit nears ~1 TB on the primary: detach old months to object storage |

**Wrap-up:** walk the list. Upload (create, parts, complete), view and download (\`302\`), clients uploading back (same endpoints, client role), permissions and share links, versions, audit. Then the NFRs: isolation (scoping, per-firm key prefix), encryption (both stores), 7 years (partitions), 99.9% (standby, replicated storage).`,
        },
        {
          kind: "drill",
          prompt: "Match each thing left out to the trigger that brings it in.",
          pairs: [
            { left: "Search engine", right: "Full-text search becomes a requirement" },
            { left: "Per-firm databases", right: "A contract demands physical separation" },
            { left: "Multi-region", right: "Data residency rules" },
            { left: "Audit archiving", right: "Audit outgrows the primary" },
          ],
        },
      ],
      sources: [{ url: "https://www.postgresql.org/docs/current/ddl-partitioning.html", title: "PostgreSQL: table partitioning" }],
    },
  ],
  challenges: [
    {
      id: "11-bytes-path",
      type: "quiz",
      prompt: "A client downloads a 700 MB tax archive. How should the bytes travel?",
      options: [
        "Straight from object storage, through a signed URL the API issues after checking permission",
        "Through the API server, so it can check permission on every chunk",
        "From a `bytea` column in Postgres, streamed to the browser by the API in chunks",
        "From a public bucket URL, since the document id is hard to guess",
      ],
      answer: 0,
      explain: "Permission is checked once, when the URL is signed; after that the bytes don't need your servers. Proxying 40 TB a month ties up app servers for minutes per large file, and a public URL has no permission check at all.",
    },
    {
      id: "11-complete-202",
      type: "quiz",
      prompt: "The browser finished uploading and calls `POST .../versions/1204/complete`. The scan takes about a minute. What should `complete` answer?",
      options: [
        "`202 Accepted`: the version stays `pending` until the scan marks it `ready`",
        "`201 Created`: the upload created the version, so the document is ready to download",
        "`200 OK`, after holding the request open until the scan finishes",
        "`204 No Content`: the bytes are already in storage",
      ],
      answer: 0,
      explain: "`202` means accepted for processing, not finished (RFC 9110). The client polls the version or gets notified; downloads answer `409` until the status is `ready`.",
    },
    {
      id: "11-sign-checks",
      type: "multi",
      prompt: "Which checks must pass before the API returns a signed download URL?",
      options: [
        "The document's `firm_id` matches the caller's token",
        "The caller is a member of the document's workspace",
        "The version's status is `ready`",
        "The file is smaller than 100 MB",
        "The caller has downloaded this document before",
        "The caller's browser supports multipart downloads",
      ],
      answers: [0, 1, 2],
      explain: "Tenant, membership and scan status are the three gates. Once the URL exists, storage checks only its signature and expiry, so nothing after this point can stop it.",
    },
    {
      id: "11-revoke-url",
      type: "multi",
      style: "truefalse",
      prompt: "Revoking a share link also stops a signed download URL that was issued from it a minute ago.",
      options: ["True", "False"],
      answers: [1],
      explain: "Storage validates a signed URL by its signature and expiry alone; it never asks your database. Revocation stops new URLs, and the 5-minute expiry bounds the old ones.",
    },
    {
      id: "11-upload-order",
      type: "order",
      prompt: "Put a large upload in order.",
      steps: [
        "The API checks the caller's role in the workspace",
        "The API inserts a `pending` version and returns signed part URLs",
        "The browser uploads the parts straight to object storage",
        "The browser calls `complete`; the API finishes the upload and queues a scan",
        "A worker scans the file and records its SHA-256",
        "The worker marks the version `ready` and sets `current_version_id`",
      ],
      explain: "Permission first, bytes direct, visibility last: the document points at a version only once it's complete and clean.",
    },
    {
      id: "11-nfr-match",
      type: "match",
      prompt: "Match each requirement to the mechanism that meets it.",
      pairs: [
        { left: "Strict tenant isolation", right: "`firm_id` in every query and a per-firm key prefix" },
        { left: "Encryption at rest", right: "Server-side encryption with managed keys" },
        { left: "Audit kept 7 years", right: "Append-only table, one partition per month" },
        { left: "Share links that expire", right: "A hashed random token with `expires_at`" },
        { left: "Files up to 1 GB", right: "Multipart upload to signed URLs" },
        { left: "No infected downloads", right: "Versions stay `pending` until the scan passes" },
      ],
      explain: "The wrap-up means pointing at the mechanism for each requirement. If you can't point at one, a requirement went missing.",
    },
    {
      id: "11-token-cloze",
      type: "cloze",
      prompt: "Complete the rule.",
      text: "A share link's token is stored only as a {{1}}, so a leaked database backup contains no working links.",
      blanks: [{ answers: ["SHA-256 hash", "SHA-256", "sha256 hash", "hash"] }],
      bank: ["SHA-256 hash", "base64 string", "plain UUID", "signed JWT"],
      explain: "Opening a link hashes the presented token and looks up the row. A random 32-byte token needs no slow password hash, because guessing it is already infeasible.",
    },
    {
      id: "11-where-it-lives",
      type: "sort",
      prompt: "Postgres or object storage? Sort where each thing lives.",
      buckets: ["Postgres", "Object storage"],
      items: [
        { text: "Document names and folders", bucket: 0 },
        { text: "The version list with sizes and SHA-256", bucket: 0 },
        { text: "Workspace roles", bucket: 0 },
        { text: "Share-link token hashes", bucket: 0 },
        { text: "Audit events", bucket: 0 },
        { text: "The bytes of every version", bucket: 1 },
        { text: "Rendered previews", bucket: 1 },
        { text: "Parts of an unfinished upload", bucket: 1 },
      ],
      explain: "Postgres holds what you query, join and constrain; object storage holds large opaque bytes addressed by key. `storage_key` links the two.",
    },
    { id: "11-fc-202", type: "flashcard", prompt: "Response to `complete` while the scan still runs", back: "`202 Accepted`" },
    { id: "11-fc-url-life", type: "flashcard", prompt: "How long a signed download URL lives in this design", back: "5 minutes" },
    { id: "11-fc-retention", type: "flashcard", prompt: "How 7-year audit retention is enforced", back: "Drop the oldest partition" },
    {
      id: "11-revoke-written",
      type: "written",
      prompt: "A firm removes a client's access, but the client downloaded their tax return last week. What can the system do, and what can't it?",
      seconds: 180,
      keyPoints: [
        "A downloaded copy can't be recalled; revoking only stops future access",
        "Remove the membership, revoke share links and end sessions; the next request is refused",
        "Signed URLs already issued stay valid until they expire, which is why they last minutes",
        "The audit trail shows which versions the client viewed or downloaded, when and from where",
        "More control is a new requirement: per-user watermarks or view-only previews",
      ],
      model: "It can't take the file back. Once bytes reach the client's device, revocation only governs what happens next. The system can remove the client's workspace membership, so every later request is refused with `403`, or `404` for documents they can no longer see; revoke any share links on those documents; and end their sessions. Signed URLs it already issued keep working until they expire, which is why they live 5 minutes. Then the firm can show exactly what was exposed: the audit trail lists which versions the client viewed or downloaded, when, and from which IP, kept for 7 years. If the firm needs more than that, it's a new requirement: per-user watermarks on downloads deter sharing, and view-only previews avoid handing over the file at all, at some cost in convenience. Remedies for the copy itself are legal, not technical.",
      explain: "Access control works on requests, not on copies. A strong answer separates what revocation stops from what the audit proves.",
    },
    {
      id: "11-documents-variant",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design a secure file exchange where accountants collect tax documents from their clients.",
      model: `### Assumptions and scale
- **Tenants:** ~2,000 accounting firms, ~20k accountants, ~300k clients. Strict isolation per firm.
- **Scope confirmed:** document requests (a checklist per client and tax year), client uploads against checklist items (by magic link or account, often from a phone), accountant review and download, reminders for missing items, and an audit trail kept 7 years.
- **DAU:** ~20k in tax season (Feb–Apr), a few thousand otherwise.
- **Writes:** ~10 files per client per year → 3M uploads/year, 70% within 90 days ≈ 23k/day ≈ 0.3/s, ~1.5/s in the peak hour.
- **Reads:** each file downloaded ~2× → ~6M/year, ~3/s at peak; status pages ~10/s at peak. Read:write for files ≈ 2:1.
- **Sizes:** phone photos and PDFs, 1.5 MB average, 200 MB max → ~4.5 TB/year of files, ~32 TB over 7 years. Metadata a few GB/year; audit ~15M events/year.
- **Consistency:** strong for metadata and permissions; a file reaches the accountant only after its scan.
- **Regions:** one country, one region; data stays in the country.
- **Security:** MFA for accountants; magic links expire after 7 days.
- **Out of scope:** e-signature, OCR and form extraction, tax preparation, payments, in-browser editing, full-text search, sharing between clients.

### Functional requirements
- **Core:**
  1. An accountant creates a document request for a client and tax year: checklist items and a due date.
  2. The client uploads files against items, from a magic link or their account.
  3. The accountant sees what's missing, downloads files, and accepts or rejects each item with a note.
  4. Reminders for missing items before the due date.
  5. Audit trail of uploads, views and downloads, kept 7 years.
- **Out of scope:** as listed above.

### Non-functional requirements
- Strict tenant isolation; encryption in transit and at rest; MFA for accountants.
- Uploads survive flaky phone networks: multipart for files over ~20 MB.
- No file reaches an accountant before a malware scan.
- 99.9% (≈ 8.8 h/year); no committed metadata lost.
- Files and audit kept 7 years, then deleted.
- Status pages p95 < 500 ms.

### Data model
| Table | Key columns | Notes |
|---|---|---|
| \`firms\`, \`users\` | \`users(firm_id, role, mfa_enabled)\` | Accountants |
| \`clients\` | \`id\`, \`firm_id\`, \`email\`, \`phone\` | |
| \`doc_requests\` | \`id\`, \`firm_id\`, \`client_id\`, \`tax_year\`, \`due_on\`, \`status\` | \`UNIQUE (firm_id, client_id, tax_year)\` |
| \`request_items\` | \`id\`, \`firm_id\`, \`request_id\`, \`label\`, \`status\` (missing, uploaded, accepted, rejected), \`note\` | |
| \`files\` | \`id\`, \`firm_id\`, \`item_id\`, \`storage_key\`, \`size\`, \`sha256\`, \`status\` (pending, ready, infected), \`uploaded_at\` | \`uploaded_at\` set by \`complete\` |
| \`upload_links\` | \`token_hash\` PK, \`firm_id\`, \`request_id\`, \`expires_at\`, \`revoked_at\` | Token stored hashed |
| \`reminders\` | \`request_id\`, \`due_at\`, \`sent_at\` | |
| \`audit_events\` | PK \`(id, occurred_at)\`, \`firm_id\`, \`actor\`, \`action\`, \`file_id\`, \`ip\` | Partitioned by month |

- **Invariant:** every row carries \`firm_id\`, and children reference parents by composite keys such as \`(firm_id, request_id) REFERENCES doc_requests (firm_id, id)\`, so a file can never attach to another firm's request. A row-level security policy on \`firm_id\` backs up the app's filters.
- **Indexes:** \`doc_requests (firm_id, status, due_on)\` for the open-requests list; \`request_items (request_id)\`; \`files (item_id)\`; \`reminders (due_at) WHERE sent_at IS NULL\`.

### API
- **Auth:** accountants sign in with SSO or password plus MFA; the token carries \`firm_id\`, \`user_id\` and role. Clients use their account, or a magic link exchanged for a session scoped to one request.
- **Scoping:** every query filters on the token's \`firm_id\` (and, for clients, the request); anything else is \`404\`. Errors use problem details.

| Requirement | Endpoint | Success | Errors |
|---|---|---|---|
| Create request | \`POST /v1/clients/{id}/requests {tax_year, due_on, items}\` + \`Idempotency-Key\` | \`201 {id}\`, emails a link | \`409\` exists for that year |
| Open requests | \`GET /v1/requests?status=open&cursor=\` | \`200 {items, next_cursor}\` | |
| Request status | \`GET /v1/requests/{id}\` | \`200\`, items with status | \`404\` |
| Upload | \`POST /v1/requests/{id}/items/{item_id}/files {name, size}\` | \`201 {file_id, upload}\` | \`422\` over 200 MB, \`403\` |
| Finish | \`POST /v1/files/{id}/complete\` | \`202\`, scanning | \`422\` size mismatch |
| Download | \`GET /v1/files/{id}/download\` | \`302\` to a 5-minute signed \`GET\` | \`409\` not scanned yet |
| Review | \`PATCH /v1/requests/{id}/items/{item_id} {status, note}\` | \`200\` | \`409\` nothing uploaded |
| Magic link | \`POST /v1/sessions/magic-link {token}\` | \`200\`, a scoped session | \`410\` expired or revoked |
| Audit | \`GET /v1/clients/{id}/audit?cursor=\` | \`200 {items, next_cursor}\` | \`403\` |

- Reminders have no endpoint: a worker sends them.

### High-level design
- **Components:** browser or phone → load balancer → stateless API → Postgres primary + standby; object storage with a per-firm prefix and server-side encryption; workers fed by a \`jobs\` table.

1. **Request:** one transaction inserts the request, its items and reminder rows; the API emails the magic link.
2. **Upload:** the client gets signed URLs for one new key, uploads straight to storage, calls \`complete\`; a worker scans and hashes, marks the file \`ready\` and the item \`uploaded\`, and adds it to the accountant's daily digest.
3. **Download:** the API checks firm, role and \`ready\`, writes an audit row, answers \`302\`.
4. **Reminders:** workers claim due rows with \`FOR UPDATE SKIP LOCKED\` and email or text the client the missing items.
5. **Retention:** a nightly job deletes files and requests past 7 years, objects first, and drops expired audit partitions.

### Deep dives
1. **Magic links and phone uploads.** Token: 32 random bytes, stored as SHA-256, scoped to one request, 7-day expiry, revocable, rate-limited per IP. It's exchanged for a session that can only read and upload to that request. Files over 20 MB go multipart so a phone can resume; a bucket rule aborts unfinished uploads after a day, and a sweeper deletes files never completed (no \`uploaded_at\`) after 24 h; files waiting on a slow scan are kept.
2. **Isolation and encryption.** Firm scoping in three places: the token, every query (backed by composite keys and RLS), and the storage key prefix; the API signs URLs only for keys under the caller's firm. Encryption: server-side with managed keys in storage, encrypted Postgres volumes, TLS. Signed URLs live 5 minutes and are never logged.
3. **Scan, then audit.** Files stay \`pending\` until the scan passes; \`infected\` files move to a quarantine prefix and the client is asked to upload again. Audit rows are written before each URL is issued, by a role that can only insert; monthly partitions make 7-year retention a \`DROP\`.

### Not yet
| Left out | Trigger |
|---|---|
| Per-firm encryption keys or databases | A firm's contract demands it |
| OCR and auto-classification | It becomes a requirement |
| Full-text search | Same; until then labels and names are searched in Postgres |
| A separate queue service | Jobs outgrow a Postgres table (thousands/s); today ~1.5 uploads/s |
| Multi-region | Firms in other countries with residency rules |`,
      keyPoints: [
        "Core: document requests with checklist items, client uploads by magic link or account, accountant review and download, reminders for missing items, 7-year audit trail",
        "Files in object storage under a per-firm prefix, moved through short-lived signed URLs; metadata in Postgres",
        "Every row carries firm_id; composite foreign keys and row-level security back up query scoping",
        "Magic-link tokens are random, stored hashed, scoped to one request, expiring and revocable",
        "Files stay pending until a malware scan marks them ready; only ready files can be downloaded",
        "Endpoints: create request with Idempotency-Key, upload + complete (202), download (302 to a signed URL), review item, cursor-paginated open requests",
        "Audit row written before each URL is issued; append-only, monthly partitions, dropped after 7 years",
        "Keeps one Postgres and a jobs table at ~1.5 uploads/s peak; no search engine, per-firm databases or separate queue",
      ],
      explain: "The variant flips the direction: clients upload and accountants download. The hard parts are taking files from phones safely and proving who saw what, still with one Postgres and object storage.",
    },
  ],
};

export default level;
