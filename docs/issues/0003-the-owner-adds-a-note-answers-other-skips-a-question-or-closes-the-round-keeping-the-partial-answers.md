---
type: Issue
title: The owner adds a note, answers other, skips a question or closes the round keeping the partial answers
description: Notes, other, skip and cancel with partial answers, as ADR 0001 states.
status: open
blocked_by: [0001]
timestamp: 2026-12-07T02:54:51Z
---

## 0003. The owner adds a note, answers other, skips a question or closes the round keeping the partial answers

The owner can qualify or refuse an answer: a note on any answer, a free "other" answer, skipping a question, and closing the round with the partial answers kept.

### Scope

- Keys on a page: `n` adds a note, `o` types an "other" answer, `s` skips.
- The summary shows notes, "other" and skipped questions.
- Closing the pane (Esc, `ctrl+x x`) returns `cancelled: true` with every answer given so far.

### Acceptance

- A1: each result form returns as ADR 0001 states: `{ id, choice, note }`, `{ id, other }`, `{ id, skipped: true }`. Proof: `claude plugin test .`.
- A2: a closed pane returns `cancelled: true` with the partial answers, notes included. Proof: `claude plugin test .`.
- A3: an aborted turn closes the pane and the call ends. Proof: `claude plugin test .`.
