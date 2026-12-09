---
type: Issue
title: Each page shows the question's Markdown context and each option's description
description: Pages draw Markdown context and each option's example and consequence, fitting 80 columns.
status: open
blocked_by: [0001]
timestamp: 2026-12-07T02:54:51Z
---

## 0002. Each page shows the question's Markdown context and each option's description

Each page shows the whole question: Markdown context, and under each option its example and its consequence, so the owner decides without scrolling the chat.

### Scope

- Core schema gains `context` (Markdown) on a question and `description` (plain text: what the owner gets, by example, and its cost) on an option, both optional; `ask` and `queue` share the question schema.
- The `ask` page draws the context with `Markdown` and each option's description under its label, wrapping to the pane's width.
- The pending pane draws the same context and descriptions, after the pending-list slice of issue 0009.

### Acceptance

- A1: a question with context, examples and consequences draws all of them on its page. Proof: `claude plugin test .`.
- A2: no page cuts text horizontally from 80 columns up. Proof: a test mounting the pane at 80 columns.
- A3: a seven-question round, accepting every recommendation, is answered in at most eight keys. Proof: `claude plugin test .`.

### Decision

- 2026-12-09, owner: one free-text `description` per option, where the model writes what the owner gets by example and its cost; ADR 0001 amended. Not taken: separate `example` and `consequence` fields, as ADR 0001 first named them.
- 2026-12-09, owner: every option's description is visible under its label and wrapped to the pane's width; the pane scrolls when the page is taller than its room. Not taken: labels only, with the cursor option's detail in a block below.
- The description is drawn in the default foreground, indented under its label, never dimmed: issue 0008's owner rule keeps content text out of `subtle` and `dimColor` for legibility. The context is drawn with the engine's `Markdown` element, not dimmed either.
- The pane asks for rows counting each context and description wrapped at an assumed body width; a page taller than the room it gets scrolls in the pane body.
- 2026-12-09, owner: the pending pane (`queue`) draws the same context, descriptions and images as the `ask` page, in a slice after the pending-list slice of issue 0009 (another session's work), agreed with that session. Not taken: titles only with Enter opening the whole question in the `ask` pane; `queue` refusing the fields.
- A narrow terminal reaches the context and descriptions through the pane opened with `/question` (issue 0010); the native dialog, which takes labels only, goes.

### Plan

- S1: `context` and `description` in the core; the `ask` page draws the context and each option's wrapped description; the pane's row count counts wrapped rows | files: core/round.ts, types/index.d.ts, hooks/draw.tsx, hooks/register.tsx, tests/round.test.ts, tests/ask.test.tsx | after: none | demo: a live `ask` call at 80 columns, nothing cut
- S4: the pending pane draws context, descriptions and images | files: hooks/queue.tsx, tests/queue.test.tsx | after: issue 0004 S3 and issue 0009's pending-list slice, agreed with that session
