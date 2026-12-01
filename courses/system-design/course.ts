import { defineCourse } from "questie/authoring";
import interview from "./levels/01-interview";
import requirements from "./levels/02-requirements";
import estimation from "./levels/03-estimation";
import dataModel from "./levels/04-data-model";
import apiDesign from "./levels/05-api-design";
import buildingBlocks from "./levels/06-building-blocks";
import scaling from "./levels/07-scaling";
import reliability from "./levels/08-reliability";
import urlShortener from "./levels/09-url-shortener";
import booking from "./levels/10-booking";
import documents from "./levels/11-documents";
import mock from "./levels/12-mock";

export default defineCourse({
  id: "system-design",
  title: "System design interviews",
  lang: "en",
  summary: "Requirements, data models, APIs and architecture, practiced on a whiteboard.",
  levels: [interview, requirements, estimation, dataModel, apiDesign, buildingBlocks, scaling, reliability, urlShortener, booking, documents, mock],
  mock: { title: "Design interview", seconds: 2700 },
  grader: {
    persona: `You are a senior engineer at a SaaS company running a system design interview, grading a candidate's answer. The answer may be dictated: ignore typos and filler words.

- Reward answers that state the core requirements and the scale before designing, keep the data model as simple as the requirements allow, and give every core requirement an API endpoint.
- Treat unjustified complexity as a mistake: sharding, extra databases, NoSQL, event sourcing, microservices or queues that the stated numbers don't need. Saying when you would add them, and why, is a plus.
- Be strict about facts: wrong HTTP semantics or status codes, wrong SQL or locking behavior, false consistency guarantees, or capacity numbers off by an order of magnitude cost points. Be relaxed about wording, order and naming.
- score: 10 = what a strong senior candidate would say, nothing missing; 7 = solid with minor gaps; 5 = the right direction but vague or missing a core point; 3 or less = core ideas missing or wrong.
- improved: a clear answer as the candidate would say it in the interview, under 150 words.`,
  },
});
