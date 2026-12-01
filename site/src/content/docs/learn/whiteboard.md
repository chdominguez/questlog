---
title: Whiteboard challenges
description: Design a system on a whiteboard next to your notes, question an AI interviewer, and get graded on requirements, data model, API, architecture and trade-offs.
sidebar:
  order: 6.5
---

Whiteboard challenges are system design interviews you can run any day. You draw the design, write or dictate your notes beside it and question an AI interviewer about the requirements. Claude then grades the board and the notes together as one design, with a score from 0 to 10 for each of requirements, data model, API, architecture and trade-offs.

## Answer on the board

The board takes the wide side of the screen, with the question and your notes beside it. On narrower screens they stack: question, board, notes.

- Draw boxes, arrows and labels on the board.
- Your notes open with headings to fill in: `Functional`, `Non-functional`, `Scale`, `Out of scope` and `API`.
- Press the microphone to [dictate](/learn/written/#dictation) into your notes, in the course language.
- The corners button at the top right of the board turns it full screen. Press it again to come back.
- The board follows the app's light or dark theme.
- Your board, notes and the interviewer's answers save as you go, so a reload brings them back.

A timer, when the challenge has one, is a soft limit: past zero it counts overtime and never cuts you off.

## Ask the interviewer

Real design interviews open with questions, and so do these. Type yours in the box under your notes and press **Ask**. The interviewer holds the problem's reference design and answers in a sentence or two, as an interviewer would:

- It covers what candidates ask: users and traffic, the read and write mix, data size and retention, consistency, regions, tenancy and what is out of scope.
- It stays consistent with the reference design and with its own earlier answers. When the reference leaves a question open, it makes a reasonable call and tells you it is an assumption.
- It never gives the design away: no components, data model, API or trade-offs, and no requirements, numbers or hints you did not ask for. Estimates such as requests per second or storage are yours to work out.

Your questions and its answers appear under your notes, go to the grader with them and are saved with your attempt. The requirements score rewards clarifying what the core requirements and the scale depend on.

## Grade

Press **Grade** when your design is ready, or Ctrl+Enter / Cmd+Enter in the notes. Claude gets:

- A snapshot of your board, on a white background whatever your theme.
- The text read off the board: every label, and every arrow between two shapes as `From → To (label)`. Snap your arrows to the boxes they connect and the grader reads each link.
- Your notes, with your questions to the interviewer and its answers.

It grades all three as one design, on five areas:

| Area | A strong answer |
|---|---|
| Requirements | States the core functional requirements, what is out of scope and non-functional requirements with numbers before designing, then meets every core requirement |
| Data model | Has the entities, keys, constraints and indexes the requirements need, and no more |
| API | Gives every core requirement an endpoint with method, path, key fields and status codes, with paginated lists, idempotent retries, auth and tenant scoping, and defined errors |
| Architecture | Uses components and data flow that serve the requirements, each one earning its place |
| Trade-offs | Lets numbers drive the choices: bottlenecks, failure handling, consistency, and what to add later and what triggers it |

Each area gets a score from 0 to 10 and a note on what to fix or what makes it strong. The design as a whole gets a score from 0 to 10, the key points you covered, the ones you missed and any mistakes, with the model answer to compare.

Missing a core requirement or over-engineering the data layer caps the score at 6. Sharding, extra databases or Kafka at a scale one relational database handles cost points, so keep the design as simple as the numbers allow.

The score counts like any [written answer](/learn/written/): 7 to 10 is right, 4 to 6 partial, and a miss never costs a life. **Show model answer** is free: read the reference design, then rate yourself.

## Mock design interviews

When a course's boss level has whiteboard challenges, its [mock exam](/learn/mock/) is a design interview: one of those challenges, picked at random, against the exam clock.

- **Grade** is included in the exam price.
- The interviewer takes your questions as you design.
- When time runs out, your board and notes are saved. **Answers** on the results screen opens them.

## Your boards, kept

Every attempt you grade or rate is saved with your board, your notes and the interviewer's answers, and a graded one with its full rubric. Open the course's **Answers** tab, pick the attempt and press **Show board**: the board reopens as you left it, read-only.

## Practice with System design interviews

The **System design interviews** library course is built around the board, with 14 whiteboard challenges. Its 12 levels run from the interview itself, requirements and estimation through data models, API design, building blocks, scaling data and reliability, then walk through three full 45-minute designs: a URL shortener, a booking system and document sharing.

The final level, **Mock interviews**, holds 8 complete design interviews of 45 minutes each: a notification service, time tracking and invoicing, team chat, a social app's home feed, rate limiting for a public API, concert ticket sales, a background job scheduler and webhook delivery. Practice any of them there, then take the **Design interview** mock exam, `1 question · 45:00`, for one at random.

## Cost and refunds

Every AI button shows its cost before you press it: **Grade** for the whole design, **Ask** for each question. In a mock exam, grading is included in the exam price. If a grade or an interviewer answer fails on our side, the credits come back at once. See [Pricing](/pricing/) for every cost and [Credits](/learn/credits/) for your history.

Course authors add whiteboard challenges with `board: true`. See [Grader and mock exams](/authoring/grader-mock/).
