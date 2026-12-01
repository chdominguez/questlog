import type { Level } from "questie/authoring";

// Objectives: run a design interview stage by stage, know what each scored area looks for, and avoid the three
// classic failures: boxes before requirements, an over-built data layer, and API gaps.

const PLAN = `flowchart LR
  R["Requirements<br/>~5 min"] --> E["Core entities<br/>~3 min"]
  E --> A["API<br/>~5 min"]
  A --> H["High-level design<br/>~15 min"]
  H --> D["Deep dives<br/>~10 min"]
  D --> W["Wrap-up<br/>~5 min"]
  W -.->|"re-check every FR"| R`;

const BOARD = `flowchart LR
  C["Client"] -->|"write, sync<br/>POST /v1/bookings"| API["API servers"]
  API -->|"write, sync<br/>INSERT booking"| DB[("Postgres")]
  API -->|"read, sync<br/>free rooms"| DB
  DB -.->|"async<br/>email job row"| WK["Worker"]
  WK -.->|"async<br/>send email"| EM["Email provider"]`;

const level: Level = {
  id: "01-interview",
  order: 1,
  title: "The interview",
  theory: [
    {
      title: "What gets scored",
      tip: "Every box you draw should trace back to a requirement or a number.",
      blocks: [
        {
          kind: "md",
          text: `Most rubrics score six areas. Five are about the design; the sixth is how you get there.

| Area | What the interviewer looks for | The common miss |
|---|---|---|
| Requirements | 3–5 core functional requirements, an out-of-scope list, and non-functional requirements with numbers, all before any boxes | Boxes in minute two; a core requirement that never gets designed |
| Data model | Entities, keys and constraints that serve the requirements, and nothing more | Sharding, a second database or Kafka at 200 QPS |
| API | One endpoint per core requirement: method, path, key fields, status codes, pagination, idempotency, auth | A requirement with no endpoint; the tenant read from the request body |
| Architecture | Components that each earn their place, and data flow you can trace | Boxes with no reason and arrows with no labels |
| Trade-offs | Choices driven by numbers, failure handling, and what you'd add later with its trigger | "It scales" with no number behind it |
| Communication | You drive, think out loud and check in | Silence, or ten minutes of monologue |

**What senior looks like.** You drive the conversation instead of waiting for prompts. You state assumptions and write them down. You use numbers: QPS, data size, latency targets. You pick the simplest design that meets them, usually a stateless API and one relational database. And you say when it would evolve: "if writes pass a few thousand per second, I'd partition by \`tenant_id\`."`,
        },
        {
          kind: "drill",
          prompt: "Match each area to what the interviewer looks for.",
          pairs: [
            { left: "Requirements", right: "Core FRs and numbers before boxes" },
            { left: "Data model", right: "Only what the requirements need" },
            { left: "API", right: "An endpoint per core requirement" },
            { left: "Architecture", right: "Every component earns its place" },
            { left: "Trade-offs", right: "Numbers drive each choice" },
            { left: "Communication", right: "You drive and check in" },
          ],
        },
      ],
    },
    {
      title: "The 45-minute plan",
      tip: "Requirements first, wrap-up last, and no stage skipped in between.",
      blocks: [
        { kind: "mermaid", src: PLAN, caption: "Six stages in a fixed order; wrap-up walks back to the requirements" },
        {
          kind: "md",
          text: `| Stage | Time | On the board |
|---|---|---|
| Requirements | ~5 min | Numbered core FRs, an "Out of scope" line, NFRs with numbers |
| Core entities | ~3 min | Entity names, key fields, relationships |
| API | ~5 min | One line per endpoint: method, path, key fields, status codes |
| High-level design | ~15 min | Boxes and labeled arrows, one path per core FR |
| Deep dives | ~10 min | Notes on the 2–3 hardest parts: the invariant, the bottleneck, failures |
| Wrap-up | ~5 min | A tick next to each FR, and a "Not yet" list with triggers |

That is about 43 minutes; the rest goes to introductions and your questions. In a 60-minute round, keep the same order and give the extra time to deep dives, about 25 minutes. If the interviewer pulls you into a deep dive early, follow, then return to the plan.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "01-p-minute-25",
            type: "quiz",
            prompt: "You're 25 minutes into a 45-minute interview. Where should you be?",
            options: ["Finishing the high-level design", "Still listing requirements", "Halfway through the deep dives", "Wrapping up"],
            answer: 0,
            explain: "Requirements, entities and API take about 13 minutes, so the high-level design runs from about minute 13 to minute 28. Deep dives start after that.",
          },
        },
      ],
    },
    {
      title: "Think out loud",
      tip: "If you can't say the trade-off, you haven't made a decision yet.",
      blocks: [
        {
          kind: "md",
          text: `Say every decision in one shape:

> Given **X**, I'll do **Y** because **Z**; the trade-off is **W**.

"Given about 200 writes/s and bookings that must never overlap, I'll use one Postgres primary with a constraint against overlaps, because it handles that load with room to spare and enforces the rule in one place. The trade-off is a single write node; if writes pass a few thousand per second, I'd partition by \`tenant_id\`."

- **Check in at stage boundaries.** "That's my requirements list. Anything you'd add or cut before I move to the API?" One question, then move on.
- **Park side topics.** Write them in a corner ("analytics: later") and return if time allows.
- **Confirm assumptions.** "I'll assume one region and 1M DAU. Does that work?"
- **When stuck, go back to requirements and numbers.** Which requirement does this box serve? What does the estimate say? The answer usually picks the design.`,
        },
      ],
    },
    {
      title: "How designs fail",
      tip: "Simple and complete beats clever with a requirement missing.",
      blocks: [
        {
          kind: "md",
          text: `Three failures sink most design rounds. Each has a mechanical fix.

| Failure | What it looks like | Fix |
|---|---|---|
| Boxes before requirements | A load balancer in minute two; a core requirement that never gets designed | Write 3–5 core FRs and NFRs with numbers first, and tick each one at wrap-up |
| An over-built data layer | Sharding, several databases, Kafka or event sourcing for a CRUD app at ~200 QPS | One relational database. Justify every addition with a number, and name the trigger for adding it later |
| API gaps | A core FR with no endpoint, lists without pagination, retried writes without idempotency, no status codes or errors, the tenant taken from the body | Trace each FR to an endpoint with method, path, fields and status codes. The tenant comes from the auth token |

Three smaller ones cost points too:
- **No numbers.** "It scales" says nothing. Two minutes of estimation tells you whether one database fits.
- **No failure handling.** Say what happens when the primary dies, a call times out, or a client retries a payment.
- **Monologuing.** Ten minutes without a pause leaves the interviewer no room to steer. Check in at each stage.`,
        },
        {
          kind: "practice",
          challenge: {
            id: "01-p-failure-fix",
            type: "match",
            prompt: "Match each failure to its fix.",
            pairs: [
              { left: "Boxes before requirements", right: "List core FRs and NFRs first" },
              { left: "Kafka for a 200-QPS CRUD app", right: "One database, plus a named trigger" },
              { left: "A core FR with no endpoint", right: "Trace each FR to an endpoint" },
              { left: "Ten minutes without a pause", right: "Check in at each stage" },
            ],
            explain: "Each failure has a fix you can apply under pressure, without needing to know more technology.",
          },
        },
      ],
    },
    {
      title: "Using the board",
      tip: "An arrow without a label is a decision you didn't explain.",
      blocks: [
        {
          kind: "md",
          text: `Use the same layout every time, so the interviewer always knows where to look:
- **Left column:** requirements (core FRs, out of scope, NFRs), then entities, then the API. This is your contract.
- **Middle:** the diagram, clients on the left and storage on the right.
- **Right column:** deep-dive notes, parked topics and the "Not yet" list.

Label every arrow with what flows: read or write, sync or async, and the call or payload. An unlabeled arrow hides exactly the decisions the interviewer wants to hear.`,
        },
        { kind: "mermaid", src: BOARD, caption: "Every arrow says what flows: read or write, sync or async" },
      ],
    },
  ],
  challenges: [
    {
      id: "01-stage-order",
      type: "order",
      prompt: "Put the stages of a 45-minute design interview in order.",
      steps: ["Requirements", "Core entities", "API", "High-level design", "Deep dives", "Wrap-up"],
      explain: "Requirements decide everything after them, and entities and the API turn them into a contract before any boxes. Deep dives need the whole design in place, and wrap-up checks it against the requirements.",
    },
    {
      id: "01-match-board",
      type: "match",
      prompt: "Match each stage to what you write on the board.",
      pairs: [
        { left: "Requirements", right: "Numbered core FRs, out of scope, NFRs with numbers" },
        { left: "Core entities", right: "Entity names, keys and relationships" },
        { left: "API", right: "Method, path, key fields and status codes" },
        { left: "High-level design", right: "Boxes and labeled arrows for each core flow" },
        { left: "Deep dives", right: "Notes on the invariant, the bottleneck and failures" },
        { left: "Wrap-up", right: "A tick next to each FR and a \"Not yet\" list" },
      ],
      explain: "Each stage leaves something on the board that the next one builds on, and wrap-up checks all of it against the requirements.",
    },
    {
      id: "01-sort-signals",
      type: "sort",
      prompt: "Sort what a candidate does into strong signals and red flags.",
      buckets: ["Strong signal", "Red flag"],
      items: [
        { text: "Writes core requirements and out of scope before drawing", bucket: 0 },
        { text: "Says one Postgres handles 300 QPS and names when to add a replica", bucket: 0 },
        { text: "Checks in with the interviewer at the end of each stage", bucket: 0 },
        { text: "Walks the requirements list at wrap-up", bucket: 0 },
        { text: "Draws Kafka and three databases in minute two", bucket: 1 },
        { text: "Says \"it scales\" without a number", bucket: 1 },
        { text: "Talks for ten minutes without a pause", bucket: 1 },
        { text: "Takes `tenant_id` from the request body", bucket: 1 },
      ],
      explain: "Strong signals show requirements, numbers and simplicity driving the design. Red flags show complexity without a reason, claims without numbers, or an API that trusts the client with its tenant.",
    },
    {
      id: "01-first-move",
      type: "quiz",
      tip: "What's missing from the prompt?",
      prompt: "The interviewer says \"Design ticket sales for concerts\" and waits. What's your first move?",
      options: [
        "Restate the problem and ask about users, scale and what's in scope",
        "Sketch the high-level architecture so the interviewer sees progress",
        "Pick the database first, since everything else depends on it",
        "Estimate five years of storage before anything else",
      ],
      answer: 0,
      explain: "The prompt is vague on purpose. Pinning down users, scale and scope first keeps you from designing the wrong system, and it's the first thing the requirements area scores.",
    },
    {
      id: "01-wrap-up",
      type: "quiz",
      prompt: "Five minutes are left and your design is on the board. What's the best use of them?",
      options: [
        "Walk the requirements list, show where each one is met, and name what you'd add next and its trigger",
        "Add a cache and a queue to show you know how to scale",
        "List every technology in the design",
        "Ask the interviewer how you did",
      ],
      answer: 0,
      explain: "Walking the list catches a missed requirement while you can still fix it. Naming the next addition with its trigger shows judgment about complexity.",
    },
    {
      id: "01-side-topic",
      type: "quiz",
      prompt: "You're drawing the booking write path when the interviewer asks, \"What about analytics dashboards?\" What's the best response?",
      options: [
        "Note it in a corner as parked, say you'll come back to it, and finish the write path",
        "Switch to designing the analytics pipeline right away",
        "Say analytics is out of scope and keep going",
        "Add a data warehouse to the diagram now",
      ],
      answer: 0,
      explain: "Parking keeps the core path moving without brushing off the question. If the interviewer insists, follow: they may be steering you toward what they want to score.",
    },
    {
      id: "01-overengineering",
      type: "multi",
      prompt: "A team-tasks SaaS app expects about 100 QPS. Which choices are over-engineering at that load?",
      options: [
        "Sharding the tasks table across 16 nodes",
        "Kafka between the API and the database",
        "A separate database per microservice, for a team of three",
        "An index on the columns the main list query filters by",
        "Daily backups with point-in-time recovery",
        "Two stateless API instances behind a load balancer",
      ],
      answers: [0, 1, 2],
      explain: "One Postgres primary handles 100 QPS with plenty of headroom, so sharding, Kafka and split databases add failure modes with nothing to justify them. Indexes, backups and a second API instance for availability are cheap and serve real requirements.",
    },
    {
      id: "01-req-minutes",
      type: "cloze",
      prompt: "Fill in the time budget.",
      text: "In a 45-minute interview, spend about {{1}} minutes on requirements before drawing anything.",
      blanks: [{ answers: ["5", "five"] }],
      bank: ["5", "1", "15", "25"],
      explain: "About 5 minutes buys 3–5 core requirements and the key numbers. Much less and you design the wrong thing; much more and the design never gets finished.",
    },
    {
      id: "01-fc-decision",
      type: "flashcard",
      prompt: "Finish the sentence: \"Given X, I'll do Y because Z; ...\"",
      back: "The trade-off is W",
    },
    {
      id: "01-fc-stuck",
      type: "flashcard",
      prompt: "Stuck mid-design? Go back to these two things",
      back: "Requirements and numbers",
    },
    {
      id: "01-fc-arrows",
      type: "flashcard",
      prompt: "Every arrow says read or write, and also...",
      back: "Sync or async",
    },
    {
      id: "01-written-first-five",
      type: "written",
      prompt: "The interviewer says: \"Design a URL shortener.\" What do you do and say in the first five minutes?",
      seconds: 180,
      model: "I don't draw yet. I restate the problem and ask what changes the design: custom aliases? Expiry? Click analytics? How many links are created and followed per day? Then I write the core requirements on the left of the board: users create a short link for a long URL, anyone opening a short link is redirected, and links can expire. Out of scope: analytics dashboards, editing links, accounts beyond API keys. If the interviewer says \"you decide\", I state numbers: 100M new links a year (about 3/s) and 100 redirects per new link (about 300/s, 1,000/s at peak), so reads outnumber writes 100 to 1. NFRs: redirect p99 under 50 ms, 99.9% availability for redirects, no two links share a code, no link is lost. Five years is about 500M links, so 7 base62 characters (3.5 trillion codes) leave plenty of room. Then I check in, \"Anything you'd add or cut?\", and move to entities.",
      keyPoints: [
        "Restates the problem and asks design-changing questions before drawing anything",
        "Writes 3–5 core FRs (create a short link, redirect, expiry) and an explicit out-of-scope list",
        "Quantifies NFRs: creates and redirects per second, the read-heavy ratio, redirect latency, availability",
        "Checks in with the interviewer before moving to entities",
      ],
      explain: "The first five minutes decide what you build. A few questions, a short requirements list and a handful of numbers make every later choice defensible.",
    },
  ],
};

export default level;
