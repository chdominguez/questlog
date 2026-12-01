import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";

// Objectives: walk appointment booking end to end in an interview, with a constraint that makes double booking impossible, idempotent booking, correct time zones and reminders from one Postgres.

const DDL = `CREATE EXTENSION IF NOT EXISTS btree_gist;  -- lets one GiST index use = on bigint

CREATE TABLE availability_rules (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  clinic_id       bigint NOT NULL REFERENCES clinics(id),
  practitioner_id bigint NOT NULL REFERENCES practitioners(id),
  weekday         smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),  -- 1 = Monday
  start_time      time NOT NULL,         -- wall-clock time
  end_time        time NOT NULL,
  time_zone       text NOT NULL,         -- IANA name: 'America/New_York'
  CHECK (end_time > start_time)
);

CREATE TABLE appointments (
  id              uuid PRIMARY KEY,
  clinic_id       bigint NOT NULL REFERENCES clinics(id),
  practitioner_id bigint NOT NULL REFERENCES practitioners(id),
  patient_id      bigint NOT NULL REFERENCES patients(id),
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  status          text NOT NULL CHECK (status IN ('booked', 'canceled')),
  idempotency_key uuid NOT NULL,
  CHECK (ends_at > starts_at),
  UNIQUE (patient_id, idempotency_key),
  EXCLUDE USING gist (
    practitioner_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status = 'booked')
);

CREATE INDEX ON appointments (clinic_id, starts_at);  -- the day's schedule`;

const HLD = `flowchart LR
  PA[Patient app] --> LB[Load balancer]
  SA[Staff app] --> LB
  LB --> API[API servers, stateless]
  API --> PG[(Postgres primary)]
  PG -. replication .-> SB[(Standby)]
  RW[Reminder workers] -- "claim due rows" --> PG
  RW -- "send" --> NP[Email and SMS provider]`;

const RACE = `sequenceDiagram
  participant A as Request A
  participant DB as Postgres
  participant B as Request B
  A->>DB: INSERT Dr. Ruiz 10:00-10:30
  B->>DB: INSERT Dr. Ruiz 10:00-10:30
  Note over DB: B waits for A's transaction
  A->>DB: COMMIT
  DB-->>A: ok, the API returns 201
  DB-->>B: ERROR 23P01, the API returns 409`;

const BOOK_TX = `BEGIN;
-- the API has checked that $5 to $6 lies inside the practitioner's rules
INSERT INTO appointments (id, clinic_id, practitioner_id, patient_id,
                          starts_at, ends_at, status, idempotency_key)
VALUES ($1, $2, $3, $4, $5, $6, 'booked', $7);
INSERT INTO reminders (appointment_id, due_at)
SELECT id, starts_at - interval '24 hours' FROM appointments WHERE id = $1;
COMMIT;
-- On 23505 (same key) or 23P01 (slot taken): ROLLBACK, then look up (patient_id, $7).
--   found:     a retry. Return that appointment with the original 201.
--   not found: someone else has the slot. Return 409.`;

const TZ = `-- Monday 09:00 in New York, the week before and after DST began (2027-03-14)
SELECT (date '2027-03-08' + time '09:00') AT TIME ZONE 'America/New_York';  -- 14:00 UTC
SELECT (date '2027-03-15' + time '09:00') AT TIME ZONE 'America/New_York';  -- 13:00 UTC`;

const CLAIM = `-- every minute, in each worker; uses CREATE INDEX ON reminders (due_at) WHERE sent_at IS NULL
BEGIN;
SELECT appointment_id FROM reminders
WHERE sent_at IS NULL AND due_at <= now()
ORDER BY due_at
LIMIT 50
FOR UPDATE SKIP LOCKED;
-- send each, with the appointment id as the provider's idempotency key
UPDATE reminders SET sent_at = now() WHERE appointment_id = ANY($1);
COMMIT;`;

const level: Level = {
  id: "10-booking",
  order: 10,
  title: "Booking system",
  theory: [
    {
      title: "Requirements and numbers",
      tip: "One requirement shapes this design: never a double booking. Write it down with the word never.",
      blocks: [
        {
          kind: "md",
          text: `*Minutes 0–5 of 45.* Patients book appointments with practitioners at clinics.

**Core requirements:**
1. Practitioners set weekly availability.
2. Patients see open slots and book.
3. Patients reschedule and cancel.
4. A reminder goes out 24 h before.
5. Staff see the day's schedule.

**Out of scope:** payments, insurance, video visits.

| Number | Ballpark | What it decides |
|---|---|---|
| Tenants | 2,000 clinics, 20k practitioners | Every row and query carries \`clinic_id\` |
| Bookings | 200k/day ≈ **2.3/s**, ~12/s at the morning peak (×5) | Tiny for one primary |
| Slot searches | assume ~10 per booking → ~25/s, ~120/s at peak | Compute slots per request |
| Appointments | 73M/year × ~300 B ≈ **22 GB/year** | One node for years |
| Search latency | p99 < 300 ms | Indexed reads per practitioner |
| Double bookings | **never** | A database constraint, not an app check |
| Time | correct across time zones and DST | Instants in UTC, rules in local time |
| Availability | 99.9% (≤ 8.8 h down a year) | A standby with failover |`,
        },
      ],
    },
    {
      title: "Entities and API",
      tip: "Five requirements, five endpoints. Setting availability is the one people forget.",
      blocks: [
        { kind: "md", text: "*Minutes 5–13: entities, then the API.*" },
        { kind: "code", lang: "sql", src: DDL, title: "Rules, appointments and the invariant", highlight: hl(DDL, "EXCLUDE USING gist", "practitioner_id WITH =", "WITH &&", "WHERE (status = 'booked')") },
        {
          kind: "md",
          text: `The \`EXCLUDE\` clause is the core invariant: no two **booked** rows for one practitioner may overlap. Canceled rows drop out of the check, so their slot frees up. Slots aren't stored; they're computed from the rules minus the booked ranges.

| Requirement | Endpoint | Success | Errors |
|---|---|---|---|
| Set availability | \`PUT /v1/practitioners/{id}/availability\` \`{rules}\` | \`200\` | \`422\` overlapping rules, \`403\` |
| See slots | \`GET /v1/practitioners/{id}/slots?from=&to=\` | \`200\` \`{slots: [{starts_at, ends_at}]}\` | \`400\` range over 14 days |
| Book | \`POST /v1/appointments\` \`{practitioner_id, starts_at}\` + \`Idempotency-Key\` | \`201\` + \`Location\` | \`409\` slot taken, \`422\` not an open slot |
| Reschedule | \`PATCH /v1/appointments/{id}\` \`{starts_at}\` | \`200\` | \`409\` slot taken, \`404\` |
| Cancel | \`POST /v1/appointments/{id}/cancel\` | \`200\`, also if already canceled | \`404\` |
| Day schedule | \`GET /v1/clinics/{id}/appointments?date=&cursor=\` | \`200\` \`{items, next_cursor}\` | \`403\` |
| Reminders | none: a worker sends them | | |

- **Tenant and patient** come from the token, never the body. Staff tokens carry the clinic and a role. Every query filters on the token's clinic, so another clinic's appointment is a \`404\`.
- **Duration** comes from the visit type, so the client sends only \`starts_at\`.
- **Errors** share one problem-details body (RFC 9457) with a \`type\` such as \`slot-taken\`.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "10-p-half-open",
            type: "quiz",
            prompt: "Dr. Ruiz has a booked appointment 10:00–10:30. A patient books her 10:30–11:00. What does the exclusion constraint do?",
            options: [
              "Accepts it: `[10:00, 10:30)` and `[10:30, 11:00)` don't overlap",
              "Rejects it: both ranges contain 10:30",
              "Rejects it unless a buffer between visits is configured",
              "Accepts it only once the first appointment has ended",
            ],
            answer: 0,
            explain: "`tstzrange(a, b)` is `[)` by default: start included, end excluded. Back-to-back visits touch without overlapping, which is what a schedule needs.",
          },
        },
      ],
      sources: [
        { url: "https://www.postgresql.org/docs/current/rangetypes.html", title: "PostgreSQL: range types and exclusion constraints" },
        { url: "https://www.rfc-editor.org/rfc/rfc9457", title: "RFC 9457: Problem Details for HTTP APIs" },
      ],
    },
    {
      title: "High-level design",
      tip: "One database and one worker. Booking is a correctness problem, not a scale problem.",
      blocks: [
        { kind: "mermaid", src: HLD, caption: "Everything that must agree lives in one Postgres" },
        {
          kind: "md",
          text: `*Minutes 13–28.*
1. **Search:** the API loads the practitioner's rules, expands them for the range, and subtracts booked ranges read through the constraint's GiST index.
2. **Book, reschedule, cancel:** one transaction each. A booking inserts the appointment and its reminder row together.
3. **Remind:** workers poll Postgres for due reminders and call the provider.

At ~12 bookings/s and ~120 searches/s at peak, each extra box needs a reason, and none has one yet. A message queue for reminders would be a second system to keep in step with the appointments; a \`reminders\` table with \`due_at\` is already a durable queue that commits with the booking.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "10-p-no-cache",
            type: "quiz",
            prompt: "The interviewer asks why there's no cache in front of slot search. What's the best answer?",
            options: [
              "~120 searches/s are cheap indexed reads, and every booking changes the answer, so a cache would show taken slots",
              "A cache would make double bookings possible, since two patients could see and book the same free slot",
              "Redis can't store lists of time ranges efficiently, so slots would need a different kind of cache",
              "Health data may never be cached, so any cache in front of search would break compliance",
            ],
            answer: 0,
            explain: "The load doesn't need a cache, and staleness costs something: patients would pick slots that fail with `409`. A stale cache can't cause a double booking, though; the constraint still decides at write time.",
          },
        },
      ],
    },
    {
      title: "Deep dive: no double booking",
      tip: "If two requests can both pass your check, it isn't a check. Let the database refuse the second write.",
      blocks: [
        {
          kind: "md",
          text: `*Minutes 28–33.* Two patients press Book for Dr. Ruiz at 10:00 at the same moment.

| Approach | What happens |
|---|---|
| Check for overlaps in the app, then insert | Under READ COMMITTED or REPEATABLE READ, both checks see a free slot and both inserts commit |
| \`SELECT ... FOR UPDATE\` on overlapping rows first | A free slot has no rows to lock, so nothing waits |
| Unique index on \`(practitioner_id, starts_at)\` | Stops identical starts only; 10:00–10:30 and 10:15–10:45 both go in |
| SERIALIZABLE isolation | Works: one transaction fails and retries. Every writer must use it |
| **Exclusion constraint** | The second insert waits for the first, then fails with \`23P01\`; the API answers \`409\` |`,
        },
        { kind: "mermaid", src: RACE, caption: "The constraint makes the second insert wait, then refuses it" },
        { kind: "code", lang: "sql", src: BOOK_TX, title: "Booking, with its retry path" },
        {
          kind: "md",
          text: `The constraint covers overlaps only. Whether 10:00 is inside Dr. Ruiz's hours is the API's check against her rules, before the insert (\`422\` if not).

**Reschedule** is one \`UPDATE\` of \`starts_at\` and \`ends_at\`. The constraint checks the new range against the other booked rows; on \`23P01\` nothing changes and the patient keeps the old slot.`,
        },
      ],
      sources: [
        { url: "https://www.postgresql.org/docs/current/ddl-constraints.html", title: "PostgreSQL: exclusion constraints" },
        { url: "https://docs.stripe.com/api/idempotent_requests", title: "Stripe: idempotent requests" },
      ],
    },
    {
      title: "Deep dive: time zones and reminders, then wrap-up",
      tip: "Store instants in UTC and rules in local time. A 9:00 rule must still say 9:00 after the clocks change.",
      blocks: [
        {
          kind: "md",
          text: "*Minutes 33–38, then the wrap-up to 43.*\n\n**Time zones.** An appointment is an instant: `timestamptz`. Availability is a wall-clock rule: Mondays 09:00–12:00 in `America/New_York`. Expand the rule per local date, then convert:",
        },
        { kind: "code", lang: "sql", src: TZ, title: "Same rule, two instants" },
        {
          kind: "md",
          text: `A rule saved as "14:00 UTC" would show the March 15 slot at 10:00 local. Two days a year need care: in the spring gap, 02:00–03:00 local doesn't exist; in the autumn overlap, 01:00–02:00 happens twice. Postgres accepts both and quietly picks an offset, so skip slots in the gap and generate the repeated hour once.

**Reminders.** The booking inserts \`reminders(appointment_id, due_at, sent_at)\`; a reschedule moves \`due_at\` and clears \`sent_at\`, a cancel deletes the row.`,
        },
        { kind: "code", lang: "sql", src: CLAIM, title: "Claiming due reminders" },
        {
          kind: "md",
          text: `\`SKIP LOCKED\` lets several workers split the 09:00 burst, when thousands of reminders fall due together, without taking the same rows. It's at-least-once: a crash after sending and before \`COMMIT\` sends again, unless the provider dedupes on the key.

| Not yet | Add it when |
|---|---|
| Sharding by \`clinic_id\` | Writes or data outgrow one primary: thousands of bookings/s or multi-TB. Today ~12/s and 22 GB/year |
| A search service | Search across practitioners ("any dermatologist tomorrow") misses p99 < 300 ms |
| Calendar sync | It becomes a requirement; external busy times then go in as blocking rows |

**Wrap-up:** walk the list. Availability (\`PUT\` rules), slots (computed), book, reschedule and cancel (constraint and key), reminders (table and worker), schedule (clinic endpoint, cursor). Then the NFRs: never double-book (constraint), DST (local rules with an IANA zone), p99 (indexed reads), 99.9% (standby).`,
        },
        {
          kind: "practice",
          challenge: {
            id: "10-p-utc-rule",
            type: "multi",
            style: "truefalse",
            prompt: "A practitioner in Madrid works Mondays from 09:00. Saving her rule as `08:00 UTC` keeps her slots right all year.",
            options: ["True", "False"],
            answers: [1],
            explain: "Madrid is UTC+1 in winter and UTC+2 in summer. After the March change, 08:00 UTC is 10:00 local, and her first hour vanishes. Keep `09:00` with `Europe/Madrid` and convert per date.",
          },
        },
      ],
      sources: [{ url: "https://www.postgresql.org/docs/current/sql-select.html", title: "PostgreSQL: SELECT, the locking clause and SKIP LOCKED" }],
    },
  ],
  challenges: [
    {
      id: "10-bug-timestamp",
      type: "bug",
      prompt: "Appointments must be exact instants that read the same from any time zone. Which line is wrong?",
      lang: "sql",
      lines: [
        "CREATE TABLE appointments (",
        "  id              UUID PRIMARY KEY,",
        "  clinic_id       BIGINT NOT NULL REFERENCES clinics(id),",
        "  practitioner_id BIGINT NOT NULL REFERENCES practitioners(id),",
        "  patient_id      BIGINT NOT NULL REFERENCES patients(id),",
        "  starts_at       TIMESTAMP NOT NULL,",
        "  ends_at         TIMESTAMPTZ NOT NULL,",
        "  status          TEXT NOT NULL DEFAULT 'booked',",
        "  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()",
        ");",
      ],
      answer: 5,
      explain: "`TIMESTAMP` is `timestamp without time zone`: a wall-clock reading with no offset, so `09:00` could be any of two dozen instants depending on who reads it. `TIMESTAMPTZ` stores the instant in UTC and converts for each reader.",
    },
    {
      id: "10-instant-or-rule",
      type: "sort",
      prompt: "Instant or wall-clock rule? Sort each by how you'd store it.",
      buckets: ["An instant: `timestamptz`", "A rule: local `time` + IANA zone"],
      items: [
        { text: "When an appointment starts", bucket: 0 },
        { text: "When its 24 h reminder is due", bucket: 0 },
        { text: "When the booking was made", bucket: 0 },
        { text: "When a patient canceled", bucket: 0 },
        { text: "Dr. Ruiz works Mondays 09:00–12:00", bucket: 1 },
        { text: "The clinic's lunch break, 13:00–14:00 daily", bucket: 1 },
        { text: "Follow-up visits on Fridays from 14:00", bucket: 1 },
      ],
      explain: "Things that happen once are instants: store them in UTC. Things that repeat by the clock on the wall are rules: keep the local time and the zone, and convert each occurrence when you expand it.",
    },
    {
      id: "10-race",
      type: "quiz",
      prompt: "With no constraint, the booking handler runs a `SELECT` for overlapping booked appointments and `INSERT`s if there are none. Two patients book Dr. Ruiz at 10:00 at the same moment, under Postgres's default isolation. What happens?",
      options: [
        "Both `SELECT`s find nothing and both `INSERT`s commit: a double booking",
        "The second `SELECT` waits for the first transaction, so only one books",
        "Postgres aborts one transaction with a serialization failure",
        "The second `INSERT` fails with a unique violation",
      ],
      answer: 0,
      tip: "What does a plain read do about rows another transaction hasn't committed yet?",
      explain: "Under READ COMMITTED a plain read neither waits for nor sees the other transaction's uncommitted insert, and nothing checks the overlap at write time. A constraint, SERIALIZABLE, or a lock on a row that exists closes the gap.",
    },
    {
      id: "10-for-update",
      type: "quiz",
      prompt: "A teammate adds `FOR UPDATE` to that overlap `SELECT` to fix the race. Does it?",
      options: [
        "No: a free slot has no rows to lock, so both requests pass and insert",
        "Yes: `FOR UPDATE` locks the time range until commit",
        "Yes, as long as both requests reach the same app server",
        "No: `FOR UPDATE` can't be combined with a range condition",
      ],
      answer: 0,
      explain: "Row locks lock rows. When the slot is free there is nothing to lock, and that's exactly the case that matters. Lock a row that exists (the practitioner), or let an exclusion constraint reject the overlap.",
    },
    {
      id: "10-guarantee",
      type: "multi",
      prompt: "Which of these stops a double booking even when a support script writes to `appointments` directly?",
      options: [
        "An exclusion constraint on `practitioner_id WITH =` and `tstzrange(starts_at, ends_at) WITH &&`",
        "A unique index on `(practitioner_id, starts_at)`",
        "An overlap check in the booking service before every insert",
        "A Redis lock per practitioner, taken by the booking service",
      ],
      answers: [0],
      explain: "Only a database constraint applies to every writer. A unique index catches identical starts but lets 10:00–10:30 and 10:15–10:45 both in; service checks and locks protect only the code that remembers to use them.",
    },
    {
      id: "10-reminder-order",
      type: "order",
      prompt: "Put one pass of the reminder worker in order.",
      steps: [
        "`BEGIN` a transaction",
        "Claim up to 50 due, unsent reminders with `FOR UPDATE SKIP LOCKED`",
        "Send each through the provider with the appointment id as the idempotency key",
        "Set `sent_at = now()` on the rows that were sent",
        "`COMMIT`, which releases the row locks",
      ],
      explain: "The row locks keep other workers off these reminders until commit. A crash before `COMMIT` releases them unsent, so they're retried: at-least-once, with the key to stop a duplicate message.",
    },
    {
      id: "10-endpoint-match",
      type: "match",
      prompt: "Match each requirement to its endpoint.",
      pairs: [
        { left: "Set weekly availability", right: "`PUT /v1/practitioners/{id}/availability`" },
        { left: "See open slots", right: "`GET /v1/practitioners/{id}/slots?from&to`" },
        { left: "Book a visit", right: "`POST /v1/appointments`" },
        { left: "Reschedule a visit", right: "`PATCH /v1/appointments/{id}`" },
        { left: "Cancel a visit", right: "`POST /v1/appointments/{id}/cancel`" },
        { left: "Staff see the day", right: "`GET /v1/clinics/{id}/appointments?date`" },
      ],
      explain: "One endpoint per core requirement, each with its own status codes. Reminders are the exception: a worker delivers them, not an endpoint.",
    },
    {
      id: "10-skip-locked",
      type: "cloze",
      prompt: "Complete the claim.",
      text: "Reminder workers claim due rows with `FOR UPDATE` plus {{1}}, so no two workers take the same reminder and none waits for another.",
      blanks: [{ answers: ["SKIP LOCKED"] }],
      bank: ["SKIP LOCKED", "NOWAIT", "FOR SHARE", "KEY SHARE"],
      explain: "`SKIP LOCKED` passes over rows another worker holds instead of waiting. `NOWAIT` raises an error instead, and shared locks would let two workers send the same reminder.",
    },
    { id: "10-fc-23p01", type: "flashcard", prompt: "SQLSTATE an exclusion constraint raises on an overlap", back: "`23P01`" },
    { id: "10-fc-btree-gist", type: "flashcard", prompt: "Extension that lets one GiST exclusion constraint mix `=` and `&&`", back: "`btree_gist`" },
    { id: "10-fc-idem", type: "flashcard", prompt: "Request header that makes a retried booking safe", back: "`Idempotency-Key`" },
    {
      id: "10-double-tap",
      type: "written",
      prompt: "A patient taps Book twice on a flaky connection. What happens, end to end?",
      seconds: 240,
      keyPoints: [
        "The app creates one `Idempotency-Key` per booking attempt and sends it with every retry and repeated tap",
        "The key is stored with the appointment under a unique constraint, in the same transaction as the booking and its reminder",
        "The second request conflicts, and the server returns the original appointment and `201` instead of a second booking",
        "A concurrent duplicate never books twice: with the key on the row it waits for the first transaction and replays (a separate key store would answer `409` until the first finishes)",
        "Without the key there's still no double booking (the exclusion constraint), but the patient would see `409` for their own slot",
      ],
      model: "When the patient confirms the slot, the app creates one `Idempotency-Key` and sends it with every attempt, including the second tap and any automatic retry. The first request runs one transaction: insert the appointment with that key, insert its reminder, commit, return `201 Created`. Say that response is lost on the flaky connection. The retry carries the same key, so its insert conflicts, on the unique `(patient_id, idempotency_key)` or on the slot the first request took. On any conflict the server rolls back and looks up the key; it finds the first appointment and returns it as the original `201`. If both taps arrive at the same moment, the second insert waits for the first transaction, then conflicts and replays the same way; a separate key store would instead answer `409` until the first finishes. Either way the patient ends up with one appointment and one reminder. Without the key there would still be no double booking, because the exclusion constraint holds, but the second tap would get `409 slot taken` for the patient's own booking.",
      explain: "The idempotency key makes a retry return the first result; the constraint makes a conflicting booking impossible. A booking API needs both.",
    },
    {
      id: "10-booking-variant",
      type: "written",
      board: true,
      seconds: 2700,
      prompt: "Design online booking for a chain of hair salons where each stylist has their own schedule.",
      model: `### Assumptions and scale
- **Business:** one chain, 150 salons across 3 time zones, 1,500 stylists. Single tenant; \`salon_id\` scopes staff access.
- **Scope confirmed:** stylists' schedules (weekly hours per salon, plus time off), open times sized to the chosen service, booking, rescheduling and canceling (online or by the front desk), each salon's day view, and an SMS reminder 24 h before.
- **Users:** ~200k active customers, ~20k DAU on the booking site; ~1,500 staff.
- **Writes:** ~12k bookings/day ≈ 0.15/s; Saturday-morning peak ×5 ≈ 1/s. Changes and cancellations add ~30%.
- **Reads:** assume ~20 availability searches per booking → ~240k/day ≈ 3/s, ~15/s at peak. Read:write ≈ 20:1.
- **Services:** ~20, from 15 min to 3 h, each with a 10–15 min cleanup buffer; each stylist offers a subset.
- **Data:** ~4.4M appointments/year × ~300 B ≈ 1.3 GB/year, kept 3 years.
- **Consistency:** strong for bookings: a stylist is never double-booked, across salons too. Search results may be seconds stale; the booking re-checks.
- **Regions:** one country, one cloud region.
- **Out of scope:** payments and deposits, gift cards, loyalty, inventory, payroll and commissions, waitlists, marketing.

### Functional requirements
- **Core:**
  1. Stylists' schedules: weekly working hours per salon, plus time off.
  2. Customers pick a service and see open times for one stylist, or any stylist at a salon.
  3. Book, reschedule and cancel, online or through the front desk for phone and walk-in customers.
  4. The front desk sees the day per stylist at its salon.
  5. SMS reminder 24 h before.
- **Out of scope:** as listed above.

### Non-functional requirements
- Never double-book a stylist, time off included, enforced by the database.
- Availability search p99 < 300 ms; booking p99 < 500 ms.
- Times correct across the salons' time zones and DST.
- 99.9% (≈ 8.8 h/year); no committed booking lost (standby with synchronous replication).
- Customers see only their own appointments; staff only their salon's.

### Data model
| Table | Key columns | Notes |
|---|---|---|
| \`salons\` | \`id\`, \`time_zone\` (IANA) | The zone lives on the salon |
| \`services\` | \`id\`, \`duration_min\`, \`buffer_min\` | |
| \`stylist_services\` | PK \`(stylist_id, service_id)\` | Who offers what |
| \`working_hours\` | \`stylist_id\`, \`salon_id\`, \`weekday\`, \`start_time\`, \`end_time\` | Local wall-clock times |
| \`appointments\` | \`id\`, \`salon_id\`, \`stylist_id\`, \`customer_id\`, \`service_id\`, \`kind\` (booking or time_off), \`starts_at\`, \`busy_until\`, \`status\`, \`idempotency_key\` | Times are \`timestamptz\` |
| \`reminders\` | \`appointment_id\` PK, \`due_at\`, \`sent_at\` | Partial index on \`due_at\` where unsent |

- Plus \`stylists\` and \`customers\`.
- **Invariant:** \`EXCLUDE USING gist (stylist_id WITH =, tstzrange(starts_at, busy_until) WITH &&) WHERE (status = 'active')\`, with \`btree_gist\`. \`busy_until\` is start + duration + buffer. Time off is an appointment of kind \`time_off\` under the same constraint, so no booking can land in it. Keyed on the stylist, not the salon, so nobody is in two salons at once.
- \`UNIQUE (customer_id, idempotency_key)\` for retries.
- **Indexes:** the constraint's GiST index serves per-stylist range reads; \`(salon_id, starts_at)\` serves the day view.

### API
- **Auth:** customers sign in with a one-time SMS code, so \`customer_id\` comes from the token. Staff use SSO; \`salon_id\` and role come from the token, and front-desk bookings name the customer in the body.
- **Scoping:** every query filters on them, and other rows are \`404\`. Errors use problem details.

| Requirement | Endpoint | Success | Errors |
|---|---|---|---|
| Working hours | \`PUT /v1/stylists/{id}/working-hours {rules}\` | \`200\` | \`422\` overlapping rules, \`403\` |
| Time off | \`POST /v1/stylists/{id}/time-off {starts_at, ends_at}\` | \`201\` | \`409\` clashes with bookings, listed in the body |
| Open times | \`GET /v1/salons/{id}/availability?service_id=&from=&to=&stylist_id=\` | \`200 {slots: [{stylist_id, starts_at}]}\` | \`400\` range over 14 days |
| Book | \`POST /v1/appointments {stylist_id, service_id, starts_at}\` + \`Idempotency-Key\` | \`201\` + \`Location\` | \`409\` taken, \`422\` service not offered |
| Reschedule | \`PATCH /v1/appointments/{id} {starts_at?, stylist_id?}\` | \`200\` | \`409\`, \`404\` |
| Cancel | \`POST /v1/appointments/{id}/cancel\` | \`200\`, also if already canceled | \`404\` |
| Day view | \`GET /v1/salons/{id}/appointments?date=&cursor=\` | \`200 {items, next_cursor}\` | \`403\` |

- Reminders have no endpoint: a worker sends them.

### High-level design
- **Components:** web and app → load balancer → stateless API → Postgres primary + synchronous standby; reminder workers → SMS provider.

1. **Search:** load working hours of the stylists who offer the service at that salon (~10), expand per local date with the salon's zone, subtract busy ranges read through the GiST index, and return starts on a 15-minute grid where duration + buffer fits.
2. **Book:** one transaction inserts the appointment and its reminder. On a conflict, a matching key means a retry (replay the \`201\`); otherwise \`409\`.
3. **Reschedule:** one \`UPDATE\` of \`starts_at\`, \`busy_until\` and maybe \`stylist_id\`; the constraint re-checks, and on \`409\` the old slot stands.
4. **Remind:** workers claim due rows with \`FOR UPDATE SKIP LOCKED\` and send with the appointment id as the provider's idempotency key.

### Deep dives
1. **Variable durations.** The constraint covers the whole busy range, buffer included: a 2 h color at 10:00 with a 15-minute buffer keeps the stylist busy until 12:15, so a cut at 11:30 is refused. A check-then-insert would race, and a unique index on start time would miss overlaps; with the constraint the second insert waits, then fails with \`23P01\`. New time off over existing bookings returns \`409\` with the clashes, so staff move them first.
2. **"Any stylist".** ~10 stylists × one day of busy rows is a handful of indexed range reads: milliseconds. No cache: each booking changes the answer, and ~15 searches/s don't need one.
3. **Time zones.** Hours are stored in the salon's local time, expanded per local date, then converted, so 09:00 stays 09:00 across DST. Skip slots in the spring gap; generate the repeated autumn hour once.

### Not yet
| Left out | Trigger |
|---|---|
| A slot cache or search service | Searches grow ~100×, or cross-salon search misses p99 |
| Sharding | Thousands of bookings/s; today ~1/s and 1.3 GB/year |
| Multi-tenant (\`chain_id\` everywhere) | Selling the product to other chains |
| Deposits and no-show fees | Payments come into scope |
| Calendar sync for stylists | Requested; busy times become time-off rows |`,
      keyPoints: [
        "Core: stylist hours and time off, open times sized to the service, book/reschedule/cancel, front-desk day view, SMS reminders",
        "Exclusion constraint on stylist_id and the busy range including the buffer, for active rows; time off under the same constraint",
        "Idempotency-Key on booking, unique per customer and stored with the appointment; a conflict replays the 201 or returns 409",
        "Instants as timestamptz; working hours in local time with the salon's IANA zone, expanded per date so DST is right",
        "Open times computed from hours minus busy ranges where duration plus buffer fits; 'any stylist' checks ~10 stylists",
        "Endpoints: PUT working hours, POST time off, GET availability by service and dates, POST/PATCH/cancel appointments, cursor-paginated day view",
        "Reminders table with due_at; workers claim rows with FOR UPDATE SKIP LOCKED",
        "Keeps one Postgres at ~1 booking/s peak and ~1.3 GB/year; no cache, queue or sharding",
      ],
      explain: "Same shape as the clinic design with even smaller numbers. The new problems, variable durations, buffers and time off, are all handled by one constraint on the busy range.",
    },
  ],
};

export default level;
