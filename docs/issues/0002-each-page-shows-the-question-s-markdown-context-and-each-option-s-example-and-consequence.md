---
type: Issue
title: Each page shows the question's Markdown context and each option's example and consequence
description: Pages draw Markdown context and each option's example and consequence, fitting 80 columns.
status: open
blocked_by: [0001]
timestamp: 2026-12-07T02:54:51Z
---

## 0002. Each page shows the question's Markdown context and each option's example and consequence

Each page shows the whole question: Markdown context, and under each option its example and its consequence, so the owner decides without scrolling the chat.

### Scope

- Core schema gains `context` (Markdown), `example` and `consequence` per option, all optional.
- The page draws the context with `Markdown` and each option's example and consequence dimmed under its label, wrapping to the pane's `bodyColumns`.

### Acceptance

- A1: a question with context, examples and consequences draws all of them on its page. Proof: `claude plugin test .`.
- A2: no page cuts text horizontally from 80 columns up. Proof: a test mounting the pane at 80 columns.
- A3: a seven-question round, accepting every recommendation, is answered in at most eight keys. Proof: `claude plugin test .`.
