import type { Level } from "questie/authoring";
import { hl } from "questie/authoring";

// Objectives: write 3–5 core functional requirements and an out-of-scope list, quantify the non-functional ones,
// ask only the questions that change the design, and trace every requirement to an entity, endpoint and component.

const RIDE_FRS = `CORE  (users can...)
1. Rider requests a ride: pickup,
   destination, fare estimate
2. A nearby driver accepts or
   declines the request
3. Rider and driver see each
   other's location during the trip
4. Rider is charged when the
   trip ends

OUT OF SCOPE
ratings, scheduled rides, shared
rides, surge pricing, onboarding`;

const BOOK_REQ = `POST /v1/bookings HTTP/1.1
Host: api.example.com
Authorization: Bearer eyJhbGciOi...
Idempotency-Key: 7f3c9a2e-41d0-4b8e
Content-Type: application/json

{"room_id": 42,
 "start": "2026-12-02T09:00:00Z",
 "end": "2026-12-02T10:00:00Z"}`;

const level: Level = {
  id: "02-requirements",
  order: 2,
  title: "Requirements",
  theory: [
    {
      title: "Functional requirements",
      tip: "If it isn't on the core list, it isn't in the design. Write it under out of scope.",
      blocks: [
        {
          kind: "md",
          text: `A functional requirement says what a user can do: **"Users can …"**, with one actor, one action and one outcome. Pick the 3–5 core ones, the ones without which the product doesn't work. Everything else goes under **Out of scope**, written down, so neither of you designs it by accident.

Then confirm priorities: "These four are my core; ratings and scheduled rides are out. Sound right?"`,
        },
        { kind: "code", lang: "text", title: "Ride-hailing, on the board", src: RIDE_FRS },
        {
          kind: "md",
          text: "Number them. In the API stage each number gets an endpoint, and at wrap-up you walk the list. A good FR is testable: you can point at the endpoint that does it. \"The app is easy to use\" is not one.",
        },
      ],
    },
    {
      title: "Non-functional requirements",
      tip: "No number, no requirement. \"Fast\" is a wish; \"p99 under 200 ms\" is a target.",
      blocks: [
        {
          kind: "md",
          text: `Non-functional requirements say how well. Each needs a number, or you can't design against it.

| NFR | Quantify it as | Ride-hailing example |
|---|---|---|
| Scale | DAU, peak QPS per operation, data growth | 5M DAU; 1M rides a day; 100k online drivers send their location every 4 s |
| Latency | p50 and p99 per operation | Fare estimate p99 under 500 ms; driver matched within 10 s |
| Availability | Nines, per operation | 99.99% for requesting a ride |
| Consistency | Strong or eventual, per piece of data | One driver per ride: strong. Trip history: eventual is fine |
| Durability | RPO (data a failure may lose) and RTO (time to recover) | No completed trip or charge is ever lost |
| Security, privacy, compliance | Who sees what; PII, payments, retention | Card data stays with the payment provider; location history kept 30 days |
| Tenancy and isolation | What one customer may see of another | Business accounts see only their own employees' trips |

Quantifying exposes the hard part: rides are about 12/s, but location updates are about 25k/s. That number, not the ride count, shapes the design.

| Availability | Downtime per year | Per 30-day month |
|---|---|---|
| 99% | ≈ 3.65 days | ≈ 7.2 h |
| 99.9% | ≈ 8.8 h | ≈ 43 min |
| 99.99% | ≈ 53 min | ≈ 4.3 min |
| 99.999% | ≈ 5.3 min | ≈ 26 s |

Each nine divides the downtime budget by 10, and the cost of meeting it climbs steeply, so set nines per operation. Consistency works the same way: strong where a stale read costs money or double-books something (balances, inventory, seats, bookings); eventual where it's harmless (feeds, like counters, search results).`,
        },
        {
          kind: "drill",
          prompt: "Match each availability target to its downtime budget.",
          pairs: [
            { left: "99%", right: "≈ 3.65 days a year" },
            { left: "99.9%", right: "≈ 8.8 hours a year" },
            { left: "99.99%", right: "≈ 53 minutes a year" },
            { left: "99.999%", right: "≈ 5.3 minutes a year" },
          ],
        },
      ],
      sources: [{ url: "https://sre.google/sre-book/service-level-objectives/", title: "Site Reliability Engineering: Service Level Objectives" }],
    },
    {
      title: "Questions that change the design",
      tip: "Before you ask, know what you'd do differently with each answer.",
      blocks: [
        {
          kind: "md",
          text: `Ask only questions whose answers change the design. Work through the groups so you don't miss one:

| Group | Ask | What the answer changes |
|---|---|---|
| Users and scale | How many DAU? Peak hours? Growth in two years? | Whether one database primary fits |
| Read/write mix | Reads per write? Hot items? | Cache, read replicas |
| Data size, retention, growth | Size of a row or file? Kept how long? | Object storage, partitioning by time |
| Real-time needs | Must others see changes within seconds? | Push (WebSockets, SSE) or polling |
| Consistency | Can two users take the same seat? Can a count lag? | Transactions and constraints, or eventual |
| Geography | One region or global? Data residency? | Regions, CDN, latency budget |
| Tenancy and permissions | Business customers? Roles? Sharing? | \`tenant_id\` on every row, the auth model |
| Integrations | Payments, email, SSO, webhooks? | Async jobs, retries, idempotency |

Skip questions that don't change the design: "Which cloud?", "Which language?", "Kubernetes?". They cost minutes and signal that you think in tools.

When the interviewer says "you decide", decide: "I'll assume 1M DAU, 10 reads per write, one region." Write it down and move on. A stated assumption is a requirement you can design against.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "02-p-question-sort",
            type: "sort",
            prompt: "Does the question change the design?",
            buckets: ["Changes the design", "Skip it"],
            items: [
              { text: "Can two people book the same room at the same time?", bucket: 0 },
              { text: "Must other users see a new message within a second?", bucket: 0 },
              { text: "How long do we keep message history?", bucket: 0 },
              { text: "Must EU customers' data stay in the EU?", bucket: 0 },
              { text: "Which cloud provider do you use?", bucket: 1 },
              { text: "Should the backend be in Go or Java?", bucket: 1 },
            ],
            explain: "The first four change the data model, the storage or the deployment. Tool choices don't change the requirements, so they can wait.",
          },
        },
      ],
    },
    {
      title: "Trace requirements through the design",
      tip: "An empty cell in the trace table is a gap the interviewer finds if you don't.",
      blocks: [
        {
          kind: "md",
          text: `Keep one row per core FR and fill a column at each stage. Example: a meeting-room booking app for companies.

| Core FR | Entity | Endpoint | Component |
|---|---|---|---|
| 1. Users search free rooms by office, time and size | rooms, bookings | \`GET /v1/rooms/available?office_id=&from=&to=&capacity=\` | API, Postgres |
| 2. Users book a room for a slot, never double-booked | bookings | \`POST /v1/bookings\` → 201 or 409 | API, Postgres constraint against overlaps |
| 3. Users cancel their own booking | bookings | \`DELETE /v1/bookings/{id}\` → 204 | API, Postgres |
| 4. Users see their upcoming bookings | bookings | \`GET /v1/me/bookings?cursor=\` | API, Postgres index on user and start time |

An empty cell is a bug found early. An FR with no entity never got modeled; one with no endpoint is an API gap; one with no component never got designed. At wrap-up, walk the rows and point at each one on the board.`,
        },
        { kind: "code", lang: "http", title: "FR 2 as an endpoint", src: BOOK_REQ, highlight: hl(BOOK_REQ, "Authorization", "Idempotency-Key") },
        {
          kind: "md",
          text: "It answers `201 Created` with a `Location`, or `409 Conflict` if the slot is taken. The user and tenant come from the token, never the body. A retry with the same `Idempotency-Key` gets the first result back instead of a second booking.",
        },
      ],
      sources: [
        { url: "https://www.rfc-editor.org/rfc/rfc9110", title: "RFC 9110: HTTP Semantics" },
        { url: "https://docs.stripe.com/api/idempotent_requests", title: "Stripe API: Idempotent requests" },
      ],
    },
  ],
  challenges: [
    {
      id: "02-sort-fr-nfr",
      type: "sort",
      prompt: "Sort each requirement for a ride-hailing app.",
      buckets: ["Functional", "Non-functional"],
      items: [
        { text: "Riders can see the fare before they confirm", bucket: 0 },
        { text: "Drivers can accept or decline a request", bucket: 0 },
        { text: "Admins can export monthly trips as CSV", bucket: 0 },
        { text: "Riders can rate a driver after the trip", bucket: 0 },
        { text: "Fare estimate p99 under 500 ms", bucket: 1 },
        { text: "99.99% availability for ride requests", bucket: 1 },
        { text: "Trip data stays in the EU", bucket: 1 },
        { text: "Handles 25k location updates per second", bucket: 1 },
      ],
      explain: "Functional requirements are things a user can do. Non-functional ones are measurable qualities, such as latency, availability, residency and scale, and they size the design.",
    },
    {
      id: "02-food-mvp",
      type: "multi",
      prompt: "Pick the core functional requirements for a food-delivery MVP.",
      options: [
        "Customers browse nearby restaurants and their menus",
        "Customers place and pay for an order",
        "Customers track the order until it's delivered",
        "Loyalty points and referral codes",
        "Group orders split between friends",
        "Dish recommendations based on past orders",
      ],
      answers: [0, 1, 2],
      explain: "An MVP needs the order loop end to end: find food, order and pay, get it delivered. The rest are extras; write them under out of scope so they don't creep into the design.",
    },
    {
      id: "02-nines-cloze",
      type: "cloze",
      prompt: "Fill in the downtime budget.",
      text: "An availability target of 99.99% allows about {{1}} of downtime per year.",
      blanks: [{ answers: ["53 minutes", "53 min", "53"] }],
      bank: ["53 minutes", "8.8 hours", "5.3 minutes", "3.65 days"],
      explain: "A year has about 525,600 minutes, and 0.01% of that is about 53. Each extra nine divides the budget by 10: 99.9% allows about 8.8 hours, 99.999% about 5.3 minutes.",
    },
    {
      id: "02-match-quantify",
      type: "match",
      prompt: "Match each vague requirement to a quantified one.",
      pairs: [
        { left: "\"It should be fast\"", right: "Search p99 under 200 ms" },
        { left: "\"It should always be up\"", right: "99.9% availability per month" },
        { left: "\"It should scale\"", right: "5k peak writes/s, 2 TB in year one" },
        { left: "\"Don't lose data\"", right: "RPO under 1 minute, RTO under 1 hour" },
        { left: "\"Updates should show up quickly\"", right: "Other users see a change within 2 s" },
      ],
      explain: "A number turns a wish into a target you can design and test against. Each one points at a mechanism: indexes for p99, redundancy for nines, replication and backups for RPO and RTO.",
    },
    {
      id: "02-chat-question",
      type: "quiz",
      prompt: "You're designing a chat app. Which clarifying question changes the design the most?",
      options: [
        "How large can a group chat get, and how many messages are sent per day?",
        "Which cloud provider should we deploy on?",
        "Should the backend be written in Go or Java?",
        "Do you want microservices or a monolith?",
      ],
      answer: 0,
      explain: "Group size and message volume decide fan-out and write load: delivering each message to 5 members and to 50,000 are different systems. The others are tool or style choices that don't change the requirements.",
    },
    {
      id: "02-you-decide",
      type: "quiz",
      prompt: "You ask how many users to expect, and the interviewer says, \"You decide.\" What do you do?",
      options: [
        "State a number as an assumption, write it down, and move on",
        "Ask again until they give you a number",
        "Design for the largest scale you can imagine, to be safe",
        "Skip scale and come back to it at the end",
      ],
      answer: 0,
      explain: "\"You decide\" tests judgment. A stated assumption, such as \"1M DAU, 10 reads per write\", gives you something to design against, and the interviewer can correct it.",
    },
    {
      id: "02-order-gathering",
      type: "order",
      prompt: "Put the requirements stage in order.",
      steps: [
        "Restate the prompt and ask who the users are",
        "List 3–5 core functional requirements",
        "Write what's out of scope",
        "Quantify the non-functional requirements",
        "Confirm with the interviewer and move on",
      ],
      explain: "The users define the core features. Scope is written right next to the core list, the numbers size the design, and a check-in locks it all before you draw.",
    },
    {
      id: "02-tf-fast",
      type: "multi",
      style: "truefalse",
      prompt: "True or false: \"The system should be fast\" is a requirement you can design against.",
      options: ["True", "False"],
      answers: [1],
      explain: "Without an operation and a number it can't be sized or tested. \"Search p99 under 200 ms at 500 QPS\" can.",
    },
    {
      id: "02-fc-three-nines",
      type: "flashcard",
      prompt: "Downtime per year at 99.9% availability",
      back: "8.8 hours",
    },
    {
      id: "02-fc-counter",
      type: "flashcard",
      prompt: "The consistency a like counter can live with",
      back: "Eventual",
    },
    {
      id: "02-fc-out-of-scope",
      type: "flashcard",
      prompt: "The list you write right after the core FRs",
      back: "Out of scope",
    },
    {
      id: "02-written-rooms",
      type: "written",
      prompt: "List the core functional and non-functional requirements for a meeting-room booking app, with numbers.",
      seconds: 240,
      model: "Core FRs: 1) users search free rooms by office, time and capacity; 2) users book a room for a time slot, and a room is never double-booked; 3) users cancel their own bookings; 4) users see their upcoming bookings. Out of scope: recurring meetings, calendar sync, catering, visitor badges.\n\nNFRs: a SaaS for 200 companies with 50k users and 20k DAU. Each user searches about 10 times and books once a day: 200k reads and 20k writes a day, about 2 reads/s and 0.2 writes/s on average, under 10/s at peak. Bookings grow about 7 GB a year at 1 KB a row. Search p99 under 300 ms, booking p99 under 500 ms. 99.9% availability, about 8.8 hours of downtime a year. Strong consistency for bookings; the room list may lag by seconds. No confirmed booking is ever lost. Each company sees only its own rooms, with the tenant taken from SSO. Times stored in UTC and shown in the office's time zone.",
      keyPoints: [
        "Core FRs: search free rooms, book a slot without double booking, cancel, list my bookings",
        "An explicit out-of-scope list, such as recurring meetings and calendar sync",
        "Scale in numbers: users, DAU, reads and writes per second, data growth",
        "Latency and availability targets in numbers (p99, nines)",
        "Strong consistency for bookings, and isolation between companies",
      ],
      explain: "Numbers let you size the design. Here they show that one database is plenty and that the hard part is the no-double-booking rule, not scale.",
    },
  ],
};

export default level;
