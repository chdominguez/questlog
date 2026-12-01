import type { Level } from "questie/authoring";

// Objectives: turn users into QPS, rows into bytes and bytes into machines in under two minutes, and use the
// result to decide whether one database primary is enough or partitioning is justified.

const QPS_CALC = `reads   10M × 20 = 200M/day
        200M ÷ 86,400 ≈ 2,300/s
writes  10M × 2  =  20M/day
         20M ÷ 86,400 ≈   230/s

peak ×3 ≈ 7,000 reads/s
        ≈   700 writes/s
read:write = 10:1`;

const STORAGE_CALC = `text    2M × 1 KB     = 2 GB/day
        × 365         ≈ 730 GB/yr
        × 3 copies    ≈ 2.2 TB/yr

photos  600k × 500 KB = 300 GB/day
        × 365         ≈ 110 TB/yr`;

const DEFAULT_SHAPE = `flowchart LR
  C["Clients"] -->|"HTTPS"| LB["Load balancer"]
  LB --> APP["App servers<br/>stateless, 2+"]
  APP -->|"hot reads"| RC[("Redis cache")]
  APP -->|"writes, sync"| P[("Primary")]
  P -.->|"replication, async"| RR[("Read replica")]
  APP -->|"other reads"| RR`;

const level: Level = {
  id: "03-estimation",
  order: 3,
  title: "Estimation",
  theory: [
    {
      title: "Numbers to know",
      tip: "Learn the orders of magnitude, not the decimals.",
      blocks: [
        {
          kind: "md",
          text: `Ballparks, not benchmarks. Exact figures vary with hardware; the orders of magnitude don't.

| Operation | Time |
|---|---|
| L1 cache reference | ~1 ns |
| RAM reference | ~100 ns |
| SSD random read | ~100 µs |
| Round trip within one data center | ~0.5 ms |
| Read 1 MB sequentially from SSD | ~1 ms |
| Disk seek on a spinning HDD | ~10 ms |
| Round trip across continents | ~150 ms |

Memory is about 1,000× faster than an SSD read. One cross-continent round trip costs as much as 300 round trips inside a data center, so three sequential calls across an ocean already blow a 300 ms budget.

**Sizes.** Decimal units are fine for estimates: KB = 10³ bytes, MB = 10⁶, GB = 10⁹, TB = 10¹², PB = 10¹⁵. A short text row is ~1 KB, a photo ~500 KB, a thumbnail ~20 KB, a UUID 16 bytes, a bigint 8 bytes.

**Time.** A day has 86,400 seconds; use 10⁵ for quick math. A year is about 3 × 10⁷ seconds.`,
        },
        {
          kind: "drill",
          prompt: "Match each operation to its ballpark time.",
          pairs: [
            { left: "L1 cache reference", right: "~1 ns" },
            { left: "RAM reference", right: "~100 ns" },
            { left: "SSD random read", right: "~100 µs" },
            { left: "Round trip within one data center", right: "~0.5 ms" },
            { left: "Read 1 MB sequentially from SSD", right: "~1 ms" },
            { left: "Disk seek on a spinning HDD", right: "~10 ms" },
            { left: "Round trip across continents", right: "~150 ms" },
          ],
        },
      ],
    },
    {
      title: "From users to QPS",
      tip: "Divide by 10⁵, round, and say the peak out loud.",
      blocks: [
        {
          kind: "md",
          text: `**Average QPS = DAU × actions per user per day ÷ 86,400.**

Peak is 2–5× the average; use 3× unless the interviewer gives you a reason for more, such as a 9 a.m. rush or a ticket drop. Keep reads and writes apart, because they scale differently: reads spread across replicas and caches, while every write lands on one primary.

Worked example: 10M DAU, each doing 20 reads and 2 writes a day.`,
        },
        { kind: "code", lang: "text", title: "On the board", src: QPS_CALC },
        {
          kind: "md",
          text: "What it tells you: 700 writes/s fits one primary with room to spare. 7,000 simple reads/s is within one primary's range too; add a cache or a read replica when headroom gets thin.",
        },
        {
          kind: "practice",
          challenge: {
            id: "03-p-100m-day",
            type: "quiz",
            prompt: "100M requests a day is about how many per second on average?",
            options: ["~1,200/s", "~12,000/s", "~120/s", "~70,000/s"],
            answer: 0,
            explain: "100,000,000 ÷ 86,400 ≈ 1,157. A factor of 100 per day is a factor of 100 per second: 1M/day ≈ 12/s, 100M/day ≈ 1,200/s, 1B/day ≈ 12,000/s.",
          },
        },
      ],
    },
    {
      title: "Storage and bandwidth",
      tip: "Estimate media and rows separately; the media number decides where the bytes live.",
      blocks: [
        {
          kind: "md",
          text: `**Storage = new rows per day × row size × retention.** Then adjust:
- **Replication.** A primary with two replicas stores everything three times.
- **Indexes and overhead** add more on top; round up.
- **Media dominates.** One 500 KB photo weighs as much as 500 text rows. Photos and video go to object storage; the database keeps one row per file, with its key.

Worked example: a reviews app gets 2M reviews a day, and 30% include a photo.`,
        },
        { kind: "code", lang: "text", title: "On the board", src: STORAGE_CALC },
        {
          kind: "md",
          text: `Photos are over 99% of the bytes, and they belong in object storage. The database grows about 2 GB a day, which one node holds for years.

**Bandwidth = requests/s × response size.** If 2,000 page views/s each load 10 thumbnails of 20 KB, that's 400 MB/s, about 3.2 Gbps of egress: a job for a CDN, not for the app servers.`,
        },
      ],
    },
    {
      title: "What one machine can do",
      tip: "One primary goes further than most candidates think. Know the number before you shard.",
      blocks: [
        {
          kind: "md",
          text: `| Component | Ballpark |
|---|---|
| One relational primary (Postgres, MySQL), indexed point queries | Thousands to low tens of thousands of simple reads/s; low thousands of writes/s sustained; a few TB of data is routine |
| Plus read replicas and a cache | Reads into the hundreds of thousands/s |
| Redis, one node | ~100k simple ops/s |
| Stateless app server | Hundreds to a few thousand req/s for typical JSON APIs |

These assume simple, well-indexed queries; big joins and scans cost far more. Most interview prompts fit one primary plus read replicas and a cache, and many fit the primary alone, with two or more app servers for availability.

Sharding enters when sustained writes go beyond one primary (several thousand per second), or the data or working set outgrows one node (multi-TB). Even then it comes after indexes, a bigger instance, caching and replicas. Say that sequence out loud: it shows you know what each step buys.`,
        },
        { kind: "mermaid", src: DEFAULT_SHAPE, caption: "The default shape: one primary, with a replica and a cache added when reads call for them" },
        {
          kind: "practice",
          challenge: {
            id: "03-p-scale-steps",
            type: "order",
            prompt: "A database is slow and growing. Order the fixes from first move to last resort.",
            steps: [
              "Add the missing indexes and fix slow queries",
              "Move to a bigger instance",
              "Add a cache and read replicas",
              "Partition or shard the data",
            ],
            explain: "Each step is cheaper and less risky than the next. Sharding comes last because it changes the data model, the queries and every operation you run.",
          },
        },
      ],
    },
    {
      title: "Estimate fast, then move on",
      tip: "If the number wouldn't change your design, don't compute it.",
      blocks: [
        {
          kind: "md",
          text: `Estimation is a tool for decisions, not a math test.
- **Round aggressively.** 86,400 becomes 10⁵ and 2,315 becomes 2k. One significant figure is enough.
- **State assumptions as you go.** "Say 10M DAU, 20 reads each."
- **Two minutes at most.** Write three or four numbers on the board, under the NFRs.
- **Only estimate what changes a decision.** Do the writes fit one primary? Does the data fit one node? Is there enough media for object storage and a CDN? Skip the rest.

How it sounds: "10M DAU × 2 writes is 20M a day, about 230/s, 700 at peak. One primary takes that. Moving on."`,
        },
      ],
    },
  ],
  challenges: [
    {
      id: "03-quiz-1m-day",
      type: "quiz",
      prompt: "An endpoint gets 1 million requests a day. What's the average rate?",
      options: ["About 12 per second", "About 700 per second", "About 120 per second", "About 1 per second"],
      answer: 0,
      explain: "1,000,000 ÷ 86,400 ≈ 11.6, so about 12/s. The 700 comes from dividing by the 1,440 minutes in a day, which gives a rate per minute, not per second.",
    },
    {
      id: "03-quiz-100m-rows",
      type: "quiz",
      prompt: "A table will hold 100 million rows of about 1 KB each. How much storage is that, before indexes and replicas?",
      options: ["About 100 GB", "About 1 TB", "About 10 GB", "About 100 TB"],
      answer: 0,
      explain: "10⁸ rows × 10³ bytes = 10¹¹ bytes = 100 GB. One database node holds that with plenty of room.",
    },
    {
      id: "03-quiz-photos",
      type: "quiz",
      prompt: "10M DAU each upload 2 photos a day at about 500 KB each. How much new photo storage is that per day?",
      options: ["About 10 TB", "About 1 TB", "About 100 GB", "About 100 TB"],
      answer: 0,
      explain: "2 × 10⁷ photos × 5 × 10⁵ bytes = 10¹³ bytes = 10 TB a day, about 3.6 PB a year. That goes to object storage; the database keeps only a metadata row per photo.",
    },
    {
      id: "03-order-latency",
      type: "order",
      prompt: "Order these from fastest to slowest.",
      steps: ["L1 cache reference", "RAM reference", "SSD random read", "Disk seek on a spinning HDD", "Round trip across continents"],
      explain: "About 1 ns, 100 ns, 100 µs, 10 ms and 150 ms. Each step is at least one order of magnitude, which is why memory caches help so much and cross-continent calls hurt.",
    },
    {
      id: "03-match-ballparks",
      type: "match",
      prompt: "Match each quantity to its ballpark.",
      pairs: [
        { left: "Simple ops/s on one Redis node", right: "About 100k" },
        { left: "Sustained writes/s on one Postgres primary", right: "Low thousands" },
        { left: "Requests/s on one stateless app server", right: "Hundreds to a few thousand" },
        { left: "A short text row", right: "About 1 KB" },
        { left: "One photo", right: "About 500 KB" },
        { left: "A UUID", right: "16 bytes" },
      ],
      explain: "These ballparks tell you how many boxes a design needs. At low thousands of writes/s per primary, most apps never need a second one.",
    },
    {
      id: "03-cloze-seconds",
      type: "cloze",
      prompt: "Fill in the number.",
      text: "A day has {{1}} seconds; round it to 10⁵ for quick estimates.",
      blanks: [{ answers: ["86,400", "86400", "86 400"] }],
      bank: ["86,400", "3,600", "1,440", "604,800"],
      explain: "24 × 60 × 60 = 86,400. Dividing by 10⁵ instead gives rates about 14% low, close enough to decide whether one machine is enough.",
    },
    {
      id: "03-multi-shard",
      type: "multi",
      prompt: "Which of these need partitioning across database nodes, by the numbers?",
      options: [
        "Chat: 70k message writes/s at peak, about 150 TB a year",
        "Ad clicks: 30k writes/s sustained, 5 TB a month",
        "B2B SaaS: 300 req/s, 80% reads, 200 GB",
        "News site: 50k reads/s, 20 writes/s, 50 GB",
        "Bookings: 800 writes/s at peak, 2 TB after five years",
      ],
      answers: [0, 1],
      explain: "Partitioning is for sustained writes beyond one primary or data beyond one node. The news site's reads go to a CDN, a cache and replicas, and the other two fit one primary with room to spare.",
    },
    {
      id: "03-sort-worth-it",
      type: "sort",
      prompt: "You have two minutes for estimates in a photo-sharing design. Which numbers are worth computing?",
      buckets: ["Worth estimating", "Skip it"],
      items: [
        { text: "Peak writes per second", bucket: 0 },
        { text: "Photo storage per day", bucket: 0 },
        { text: "Image egress at peak", bucket: 0 },
        { text: "Metadata size after five years", bucket: 0 },
        { text: "CPU cores per app server", bucket: 1 },
        { text: "Bytes of HTTP headers per request", bucket: 1 },
        { text: "Exact number of app servers on day one", bucket: 1 },
        { text: "Monthly cost of the load balancer", bucket: 1 },
      ],
      explain: "The first four decide real choices: one primary or partitions, object storage, a CDN, one node or several. The rest don't change the design, so they wait for capacity planning.",
    },
    {
      id: "03-fc-continents",
      type: "flashcard",
      prompt: "Round trip across continents, roughly",
      back: "150 ms",
    },
    {
      id: "03-fc-dc-rtt",
      type: "flashcard",
      prompt: "Round trip inside one data center, roughly",
      back: "0.5 ms",
    },
    {
      id: "03-fc-peak",
      type: "flashcard",
      prompt: "Default peak-to-average traffic multiplier",
      back: "3x",
    },
    {
      id: "03-written-messaging",
      type: "written",
      prompt: "Estimate storage per day and peak write QPS for a messaging app with 50M DAU each sending 40 messages a day at 200 bytes, and say whether one database primary can take the writes.",
      seconds: 240,
      model: "Messages: 50M × 40 = 2B a day. Writes: 2 × 10⁹ ÷ 86,400 ≈ 23k/s on average, about 70k/s at a 3× peak. Storage: 2B × 200 bytes = 400 GB a day of payload, about 146 TB a year before replication. Indexes and metadata add to that, and three copies triple it.\n\nOne primary sustains low thousands of writes per second, so 70k/s is more than ten times what it can take, and 146 TB a year is far past what one node should hold. Batching and a bigger machine don't close a gap that size. Partitioning is justified by the numbers: I'd partition messages by conversation_id, so one conversation's history lives on one partition and reading it touches one node. This is the counter-case to \"one database first\": complexity is fine when a number demands it, and here two numbers do.",
      keyPoints: [
        "2B messages a day: about 23k writes/s on average and about 70k/s at peak",
        "About 400 GB a day, about 146 TB a year before replication",
        "One primary sustains low thousands of writes/s, so it can't take this load",
        "Partitioning (e.g. by conversation_id) is justified by the numbers",
      ],
      explain: "The same arithmetic that keeps most designs on one database justifies partitioning here: both the write rate and the data size are an order of magnitude past one node.",
    },
  ],
};

export default level;
