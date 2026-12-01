import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";

// Objectives: give every core requirement an endpoint with method, path, fields and status codes; paginate with cursors; make retries and concurrent edits safe; handle long work, files and push.

const CREATE = `POST /v1/invoices HTTP/1.1
Host: api.example.com
Authorization: Bearer eyJhbGciOiJSUzI1NiJ9...
Content-Type: application/json

{
  "customer_id": "cus_42",
  "currency": "USD",
  "due_date": "2026-12-31",
  "lines": [{ "description": "Consulting, November", "quantity": 10, "unit_amount": 15000 }]
}

HTTP/1.1 201 Created
Location: /v1/invoices/inv_8f3k
Content-Type: application/json

{
  "id": "inv_8f3k",
  "status": "draft",
  "customer_id": "cus_42",
  "currency": "USD",
  "total": 150000,
  "created_at": "2026-12-01T09:12:44Z"
}`;

const PROBLEM = `HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{
  "type": "https://api.example.com/problems/validation",
  "title": "Request body failed validation",
  "status": 422,
  "detail": "2 fields are invalid.",
  "errors": [
    { "pointer": "#/lines/0/quantity", "detail": "must be greater than 0" },
    { "pointer": "#/due_date", "detail": "must be on or after issue_date" }
  ]
}`;

const KEYSET = `-- Index: invoices (tenant_id, created_at DESC, id DESC)
SELECT id, customer_id, status, total, created_at
FROM invoices
WHERE tenant_id = $1                -- from the token, never from the query string
  AND (created_at, id) < ($2, $3)   -- last row of the previous page, from the cursor
ORDER BY created_at DESC, id DESC
LIMIT 51;                           -- 50 + 1: an extra row means there is a next page`;

const RETRY = `sequenceDiagram
  participant C as Client
  participant A as API
  participant D as Postgres
  C->>A: POST /v1/invoices/inv_8f3k/payments, Idempotency-Key k1
  A->>D: insert key k1 and the payment in one transaction
  D-->>A: committed
  A--xC: 201 lost to a timeout
  C->>A: same POST, same Idempotency-Key k1
  A->>D: look up k1
  D-->>A: stored 201 and body
  A-->>C: 201 replayed, no second payment`;

const ACCEPTED = `POST /v1/exports HTTP/1.1
Content-Type: application/json

{ "kind": "invoices_csv", "from": "2026-01-01", "to": "2026-11-30" }

HTTP/1.1 202 Accepted
Content-Type: application/json

{ "id": "exp_51", "status": "queued", "status_url": "/v1/exports/exp_51" }`;

const level: Level = {
  id: "05-api-design",
  order: 5,
  title: "API design",
  theory: [
    {
      title: "An endpoint for every core requirement",
      tip: "If a core requirement has no endpoint, the interviewer will notice before you do.",
      blocks: [
        {
          kind: "md",
          text: `Take your numbered core requirements and give each one a row. A requirement with no endpoint is a gap.

| Core requirement | Endpoint | Success |
|---|---|---|
| 1. Create a draft invoice | \`POST /v1/invoices\` | \`201\` + \`Location\` |
| 2. List a customer's invoices | \`GET /v1/invoices?customer_id=cus_42&status=open\` | \`200\`, paginated |
| 3. View one invoice | \`GET /v1/invoices/{id}\` | \`200\` |
| 4. Send it to the customer | \`POST /v1/invoices/{id}/send\` | \`200\`, status \`sent\` |
| 5. Record a payment | \`POST /v1/invoices/{id}/payments\` | \`201\` |

Resources are plural nouns and the method is the verb: \`POST /v1/invoices\`, never \`/createInvoice\`. An action that isn't a plain create, read, update or delete becomes a \`POST\` to a sub-path, like \`/send\`.`,
        },
        { kind: "code", lang: "http", src: CREATE, title: "Requirement 1: create an invoice", highlight: hl(CREATE, "POST /v1/invoices", "201 Created", "Location:") },
        {
          kind: "md",
          text: `Amounts are integer cents. The tenant isn't in the body: it comes from the token.

| Method | Safe | Idempotent | Use |
|---|---|---|---|
| \`GET\` | yes | yes | Read |
| \`PUT\` | no | yes | Replace the resource at a known URI |
| \`DELETE\` | no | yes | Remove it |
| \`POST\` | no | no | Create in a collection, or run an action |
| \`PATCH\` | no | not by default | Change some fields |

Safe means the client asks for no change. Idempotent means sending it twice has the same effect as sending it once (RFC 9110 §9.2).

Nest one level when the child only exists inside its parent: \`/invoices/{id}/payments\`. Stay flat when the child has its own id and is queried across parents: \`GET /v1/payments?customer_id=cus_42\`.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "05-p-void",
            type: "quiz",
            prompt: "A new requirement: cancel an invoice that was already sent. It must stay on record with status `void`. Which endpoint fits?",
            options: [
              "`POST /v1/invoices/{id}/void`",
              "`DELETE /v1/invoices/{id}`",
              "`GET /v1/invoices/{id}/void`",
              "`POST /v1/voidInvoice`",
            ],
            answer: 0,
            explain: "The invoice stays, so this is an action on it, not a delete. A GET must not change anything, and the path names the resource, not the verb.",
          },
        },
      ],
      sources: [{ url: "https://www.rfc-editor.org/rfc/rfc9110", title: "RFC 9110: HTTP Semantics" }],
    },
    {
      title: "Status codes and errors",
      tip: "One error shape everywhere means clients write one error handler.",
      blocks: [
        {
          kind: "md",
          text: `| Code | Means | Example |
|---|---|---|
| \`200 OK\` | Done, here is the result | \`GET /v1/invoices/inv_8f3k\` |
| \`201 Created\` | New resource; \`Location\` names it | \`POST /v1/invoices\` |
| \`202 Accepted\` | Queued, not done yet | \`POST /v1/exports\` |
| \`204 No Content\` | Done, nothing to return | \`DELETE /v1/webhook-endpoints/we_3\` |
| \`400 Bad Request\` | Malformed: bad JSON, wrong types | \`"quantity": "ten"\` |
| \`401 Unauthorized\` | No valid credentials | Expired token |
| \`403 Forbidden\` | Known caller, not allowed | A viewer tries to void an invoice |
| \`404 Not Found\` | No such resource for this caller | Another tenant's invoice id |
| \`409 Conflict\` | Clashes with the current state | Sending a void invoice |
| \`412 Precondition Failed\` | \`If-Match\` no longer matches | Saving over someone's newer edit |
| \`422 Unprocessable Content\` | Parses, but breaks a rule | \`due_date\` before \`issue_date\` |
| \`429 Too Many Requests\` | Slow down; see \`Retry-After\` | The 101st call this minute |
| \`500 Internal Server Error\` | Our bug | Unhandled exception |
| \`502 Bad Gateway\` | A proxy got a bad answer from upstream | App server died mid-response |
| \`503 Service Unavailable\` | Down or overloaded for now | Shedding load, with \`Retry-After\` |

- Answer \`404\`, not \`403\`, for another tenant's resources, so you don't confirm the id exists.
- Pick one rule for \`400\` vs \`422\` and keep it. A common split: \`400\` when you can't parse the request, \`422\` when it parses but breaks a rule.
- Every error has the same body: RFC 9457 problem details, \`application/problem+json\`, with \`type\`, \`title\`, \`status\`, \`detail\` and your own members, such as per-field \`errors\`.`,
        },
        { kind: "code", lang: "http", src: PROBLEM, title: "One error shape (RFC 9457)", highlight: hl(PROBLEM, "application/problem+json", "pointer") },
        {
          kind: "drill",
          prompt: "Match each code to its meaning.",
          pairs: [
            { left: "`201`", right: "Created; `Location` names it" },
            { left: "`202`", right: "Queued; not done yet" },
            { left: "`204`", right: "Done; no body" },
            { left: "`400`", right: "Can't parse the request" },
            { left: "`401`", right: "Missing or invalid credentials" },
            { left: "`403`", right: "Known caller, not allowed" },
            { left: "`404`", right: "No such resource for this caller" },
            { left: "`409`", right: "Clashes with the current state" },
            { left: "`412`", right: "`If-Match` no longer matches" },
            { left: "`422`", right: "Parses, but breaks a rule" },
            { left: "`429`", right: "Too many requests; wait" },
            { left: "`503`", right: "Down or overloaded for now" },
          ],
        },
      ],
      sources: [
        { url: "https://www.rfc-editor.org/rfc/rfc9457", title: "RFC 9457: Problem Details for HTTP APIs" },
        { url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Status", title: "MDN: HTTP response status codes" },
      ],
    },
    {
      title: "Lists that scale",
      tip: "Remember where the client stopped, not how many rows to skip.",
      blocks: [
        {
          kind: "md",
          text: `\`GET /v1/invoices?limit=50&offset=10000\` looks harmless and fails in two ways:

- **Deep pages are slow.** \`OFFSET 10000\` makes the database read and throw away 10,000 rows before it returns 50. The cost grows with the page number.
- **Pages shift under writes.** A new invoice at the top pushes every row down one place, so the next page repeats a row the client already saw. A delete makes it skip one.

Cursor (keyset) pagination remembers where the client stopped:`,
        },
        { kind: "code", lang: "sql", src: KEYSET, title: "The next page, from a cursor", highlight: hl(KEYSET, "(created_at, id) <", "ORDER BY") },
        {
          kind: "md",
          text: `- Cap \`limit\`: default 50, max 100.
- Keep a stable, unique order. \`created_at\` has ties, so add \`id\` as the tiebreaker and index exactly that order.
- Return \`next_cursor\`: an opaque token (base64 of the last row's \`created_at\` and \`id\`), \`null\` on the last page. The client sends it back as \`?cursor=\`. The first page has no cursor and skips that condition.
- Filters and sort go in query params: \`?status=open&customer_id=cus_42&sort=-created_at\`. Each sort you offer needs its own index, so offer few.

The trade-off: no jumping to page 37. Feeds, infinite scroll and sync jobs don't need it. A small admin table can keep page numbers.`,
        },
      ],
      sources: [{ url: "https://www.postgresql.org/docs/current/indexes-multicolumn.html", title: "PostgreSQL: Multicolumn indexes" }],
    },
    {
      title: "Safe retries and concurrent edits",
      tip: "The client can't tell a lost request from a lost response. The key makes both safe to retry.",
      blocks: [
        {
          kind: "md",
          text: `After a timeout the client can't know whether the server acted. \`GET\`, \`PUT\` and \`DELETE\` can be resent as they are. A \`POST\` that creates something or moves money needs an \`Idempotency-Key\` header, a convention from payment APIs that an IETF draft is standardizing:

1. The client generates a UUID per operation and sends the same one on every retry of it.
2. The server stores \`(tenant_id, key)\`, a hash of the request and the response, in the same transaction as the write.
3. A retry with that key gets the stored response replayed: same status, same body, no second payment.
4. Same key with a different body: \`422\`. Same key while the first request is still running: \`409\`, as the draft suggests, or let the retry wait on the key's unique index and replay the result once the first commits. Keys expire after about 24 hours.`,
        },
        { kind: "mermaid", src: RETRY, caption: "The response is lost, and the retry is still safe" },
        {
          kind: "md",
          text: `**Concurrent edits.** Two people open \`inv_8f3k\` and both edit it. Without a check, the second save silently overwrites the first. Make the write conditional:

- **ETag and \`If-Match\`**: \`GET\` returns \`ETag: "v7"\`, and the client sends \`PATCH\` with \`If-Match: "v7"\`. If someone saved in between, the answer is \`412 Precondition Failed\`; the client re-reads and tries again.
- **A version field**: the body carries \`"version": 7\`, and a mismatch gets \`409 Conflict\`.

Either way the database does the check: \`UPDATE invoices SET …, version = version + 1 WHERE id = $1 AND version = 7\`. Zero rows updated means someone else saved first.

**Identity comes from the token.** The user and tenant come from the verified token or session, never from a body field you don't verify. Every query carries \`WHERE tenant_id = <tenant from the token>\`, and an id from another tenant gets \`404\`.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "05-p-replay",
            type: "quiz",
            prompt: "`POST …/payments` with `Idempotency-Key: k1` timed out on the client, but the server had committed it. The client retries with `k1`. What should the server do?",
            options: [
              "Return the stored `201` and body, and create nothing",
              "Create a second payment, since the client asked twice",
              "Return `409 Conflict`, since `k1` was already used",
              "Return `200` with an empty body",
            ],
            answer: 0,
            explain: "Replaying the stored response is the point: the client gets the answer it missed, and the payment exists once. `409` is only for a retry that arrives while the first request is still running.",
          },
        },
      ],
      sources: [
        { url: "https://docs.stripe.com/api/idempotent_requests", title: "Stripe: Idempotent requests" },
        { url: "https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/", title: "AWS Builders' Library: Making retries safe with idempotent APIs" },
      ],
    },
    {
      title: "Long work, files and push",
      tip: "Don't hold a request open for work that takes more than a few seconds.",
      blocks: [
        { kind: "code", lang: "http", src: ACCEPTED, title: "Long work: 202 and a job", highlight: hl(ACCEPTED, "202 Accepted", "status_url") },
        {
          kind: "md",
          text: `The client polls \`status_url\` until \`status\` is \`done\` and a \`download_url\` appears.

- **Files** use pre-signed URLs. The API checks permissions and returns a short-lived URL signed for one object and one method. The client uploads (\`PUT\`) or downloads (\`GET\`) straight from object storage, so large bytes never pass through your servers.
- **Webhooks** push events to a customer's server. Sign each body with HMAC-SHA256 and a per-endpoint secret, and include a timestamp so receivers can reject replays. Retry failures with exponential backoff for hours. Give every event an \`id\`: delivery is at least once, so receivers dedupe and answer \`2xx\` fast.

| Need | Use |
|---|---|
| Job status every few seconds | Polling: simplest, works through every proxy |
| Live updates from server to browser | SSE: one long HTTP response, reconnects with \`Last-Event-ID\` |
| Both directions, low latency | WebSocket: chat, collaborative editing |
| Events to another company's server | Webhooks |

Rate-limited calls get \`429\` with \`Retry-After\`. Put the major version in the path (\`/v1\`). Adding a field isn't a breaking change; removing or renaming one is, and goes to \`/v2\` while \`/v1\` keeps running.

REST is the default. GraphQL fits when many clients need different shapes of the same data. gRPC fits calls between your own services.`,
        },
      ],
      sources: [
        { url: "https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html", title: "Amazon S3: Pre-signed URLs" },
        { url: "https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events", title: "MDN: Server-sent events" },
        { url: "https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API", title: "MDN: WebSockets API" },
        { url: "https://www.rfc-editor.org/rfc/rfc6585", title: "RFC 6585: Additional HTTP status codes (429)" },
      ],
    },
  ],
  challenges: [
    {
      id: "05-status-match",
      type: "match",
      prompt: "Match each situation in the invoice API to its status code.",
      pairs: [
        { left: "`POST /v1/invoices` created `inv_9`", right: "`201`" },
        { left: "An export was queued; a worker will build it", right: "`202`" },
        { left: "A webhook endpoint was deleted", right: "`204`" },
        { left: "The bearer token expired an hour ago", right: "`401`" },
        { left: "A viewer-role user tries to void an invoice", right: "`403`" },
        { left: "`If-Match` carries an ETag from before someone else's save", right: "`412`" },
        { left: "`due_date` is before `issue_date`", right: "`422`" },
        { left: "The 101st call this minute on a 100-per-minute plan", right: "`429`" },
      ],
      explain: "`201` names a new resource, `202` promises the work later, and `204` is success with no body. `401` is about who you are, `403` about what you may do, `412` about a failed precondition, `422` about rules and `429` about pace.",
    },
    {
      id: "05-idem-cloze",
      type: "cloze",
      prompt: "This payment may be retried after a timeout. Fill in the header that makes the retry safe.",
      lang: "http",
      text: `POST /v1/invoices/inv_8f3k/payments HTTP/1.1
Host: api.example.com
Authorization: Bearer eyJhbGciOiJSUzI1NiJ9...
Content-Type: application/json
{{1}}: 4f9c1e2a-7b3d-4c8e-9a51-0d6b2f8e7c13

{ "amount": 150000, "currency": "USD", "method": "card" }`,
      blanks: [{ answers: ["Idempotency-Key"] }],
      bank: ["Idempotency-Key", "If-Match", "X-Request-ID", "Retry-After"],
      explain: "The server stores the key with the result and replays it on a retry, so a timed-out payment isn't charged twice. `If-Match` guards edits against stale copies, and `X-Request-ID` only traces the call.",
    },
    {
      id: "05-offset-quiz",
      type: "quiz",
      prompt: "`GET /v1/invoices?limit=50&offset=50` fetches page 2 while new invoices are being created. What goes wrong?",
      options: [
        "New rows push older ones down, so page 2 repeats rows the client already saw",
        "Nothing: each page reads the same snapshot as page 1",
        "Only speed: deep pages get slower, but every row appears exactly once",
        "The database locks the table until the client reaches the last page",
      ],
      answer: 0,
      explain: "Each offset request runs against the data as it is now, so inserts shift rows down and deletes shift them up. Deep offsets are also slow because the database reads and discards every skipped row; a cursor fixes both.",
    },
    {
      id: "05-idempotent-quiz",
      type: "quiz",
      prompt: "Which request is idempotent by its HTTP method alone?",
      options: [
        "`DELETE /v1/webhook-endpoints/we_3`",
        "`POST /v1/invoices/inv_8f3k/payments`",
        "`POST /v1/invoices/inv_8f3k/send`",
        "`PATCH /v1/invoices/inv_8f3k` that appends a line",
      ],
      answer: 0,
      explain: "Deleting twice leaves the same state as deleting once, even if the second call returns `404`: idempotency is about the effect, not the response. The POSTs and this PATCH add something on every call.",
    },
    {
      id: "05-tenant-tf",
      type: "multi",
      style: "truefalse",
      prompt: "Once a caller is authenticated, the API can trust the `tenant_id` field in the JSON body.",
      options: ["True", "False"],
      answers: [1],
      explain: "An authenticated user can still put any tenant id in a body. Take the tenant from the verified token or session and scope every query with it.",
    },
    {
      id: "05-endpoints-multi",
      type: "multi",
      prompt: "A candidate proposes these endpoints for the invoice API. Which problems are real?",
      code: {
        lang: "text",
        src: `POST   /v1/createInvoice
GET    /v1/invoices?page=3
GET    /v1/invoices/{id}
POST   /v1/invoices/{id}/payments   body: { "tenant_id": 17, "amount": 150000 }
DELETE /v1/invoices/{id}`,
      },
      options: [
        "`/createInvoice` puts the verb in the path; it should be `POST /v1/invoices`",
        "The list has no capped `limit` or cursor, so deep pages and concurrent inserts break it",
        "The payment takes `tenant_id` from the body instead of the token",
        "Reading one invoice should use the singular path `/v1/invoice/{id}`",
        "`DELETE` needs a JSON body naming the invoice to delete",
        "`/v1` in the path is redundant and should be dropped",
      ],
      answers: [0, 1, 2],
      explain: "Paths name plural resources and the method carries the verb. Lists need a capped limit and a cursor, the tenant comes from the verified token, and the id in the path is all a DELETE needs.",
    },
    {
      id: "05-send-bug",
      type: "bug",
      prompt: "Which endpoint breaks HTTP method semantics?",
      lang: "text",
      lines: [
        "POST   /v1/invoices                        create a draft             → 201",
        "GET    /v1/invoices?status=open&cursor=…   list, newest first         → 200",
        "GET    /v1/invoices/{id}                   read one                   → 200",
        "PATCH  /v1/invoices/{id}                   edit a draft, If-Match     → 200",
        "GET    /v1/invoices/{id}/send              email it to the customer   → 200",
        "POST   /v1/invoices/{id}/payments          record a payment           → 201",
      ],
      answer: 4,
      explain: "GET must be safe: link previews, prefetchers, crawlers and retrying proxies call GETs freely, so this one can email the customer many times. Make it `POST /v1/invoices/{id}/send`.",
    },
    {
      id: "05-handling-order",
      type: "order",
      prompt: "Put the server's handling of `POST /v1/invoices/inv_8f3k/payments` in order.",
      steps: [
        "Authenticate: verify the token and read the user and tenant from it",
        "Authorize and validate: check the user's role, load the invoice scoped to that tenant, and check the body (`amount > 0`)",
        "Check the `Idempotency-Key`: if it's a retry, replay the stored response",
        "Write the payment and the key's result in one transaction",
        "Respond `201 Created` with `Location`",
      ],
      explain: "Cheap rejections come first, and nothing about the invoice is revealed before the caller is authenticated and authorized. Rules that depend on current state, such as the balance due, run inside the write, after the key check, so a retry replays its result instead of failing them.",
    },
    {
      id: "05-idempotent-sort",
      type: "sort",
      prompt: "After a timeout, which requests can the client resend as they are?",
      buckets: ["Idempotent by method", "Needs an `Idempotency-Key`"],
      items: [
        { text: "`GET /v1/invoices/inv_8f3k`", bucket: 0 },
        { text: "`HEAD /v1/invoices/inv_8f3k/pdf`", bucket: 0 },
        { text: "`PUT /v1/customers/cus_42/billing-address` with the full address", bucket: 0 },
        { text: "`DELETE /v1/api-keys/key_7`", bucket: 0 },
        { text: "`POST /v1/invoices`", bucket: 1 },
        { text: "`POST /v1/invoices/inv_8f3k/payments`", bucket: 1 },
        { text: "`POST /v1/exports`", bucket: 1 },
        { text: "`PATCH /v1/invoices/inv_8f3k` that appends a line", bucket: 1 },
      ],
      explain: "GET, HEAD, PUT and DELETE leave the same state however often they run. Each POST creates something new and this PATCH appends again, so their retries need a key the server deduplicates.",
    },
    {
      id: "05-flash-next-cursor",
      type: "flashcard",
      prompt: "Field a cursor-paginated list returns so the client can fetch the following page",
      back: "`next_cursor`",
    },
    {
      id: "05-flash-if-match",
      type: "flashcard",
      prompt: "Request header that makes a write fail with `412` if the resource changed since you read it",
      back: "`If-Match`",
    },
    {
      id: "05-flash-problem",
      type: "flashcard",
      prompt: "Content type of an RFC 9457 error body",
      back: "`application/problem+json`",
    },
    {
      id: "05-booking-written",
      type: "written",
      prompt: "Design the API for a meeting-room booking service: endpoints, key request and response fields, status codes, and how retries can't create double bookings.",
      seconds: 300,
      model: `Core requirements: list rooms, see a room's free times, book, cancel, list my bookings. User and tenant come from the bearer token, never the body. Errors use problem details.

- \`GET /v1/rooms?cursor=&limit=\` → \`200\` with \`next_cursor\`.
- \`GET /v1/rooms/{id}/availability?from=&to=\` → \`200\`, free intervals in UTC.
- \`POST /v1/bookings\` with an \`Idempotency-Key\`, body \`room_id\`, \`start\`, \`end\`, \`title\` → \`201\` + \`Location\`; \`409\` if the time is taken; \`422\` if \`end\` ≤ \`start\`; \`404\` for a room outside the tenant.
- \`GET /v1/bookings?mine=true&from=&cursor=\` → \`200\`.
- \`DELETE /v1/bookings/{id}\` → \`204\`; \`403\` if you aren't the organizer.

Retries: the client reuses its \`Idempotency-Key\`, so a timed-out POST that already succeeded replays the stored \`201\` instead of booking again. Two different requests for the same time are a race, and the database stops it: an exclusion constraint on \`(room_id, during)\` rejects the overlap, and the API maps that to \`409\`.`,
      keyPoints: [
        "An endpoint per core requirement: list rooms, availability, create a booking, list my bookings, cancel",
        "`POST /v1/bookings` returns `201` with `Location`; `409` when the time is taken, `422` for invalid times",
        "An `Idempotency-Key` on the create, so a retried POST replays the first result instead of booking twice",
        "A database constraint (exclusion on room and time range, or a unique slot) stops two different requests from double-booking",
        "User and tenant come from the token; lists use cursor pagination",
      ],
      explain: "Retries and races are different problems. The key handles one client sending twice; the constraint handles two clients racing.",
    },
  ],
};

export default level;
