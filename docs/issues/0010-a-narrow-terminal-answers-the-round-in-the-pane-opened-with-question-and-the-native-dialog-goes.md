---
type: Issue
title: A narrow terminal answers the round in the pane opened with /question, and the native dialog goes
description: Below the unasked-open floor, ask waits with the pane open undrawn and /question opens it at any width; the native dialog goes.
status: closed
timestamp: 2026-12-09T18:37:59Z
---

## 0010. A narrow terminal answers the round in the pane opened with /question, and the native dialog goes

## A narrow terminal answers the round in the pane, opened with `/question`, and the native dialog goes

Where the terminal is narrower than the unasked-open floor (144 columns, 110 for a pane the owner opened before), `ask` runs the round in the engine's native dialog (issue 0001), which takes labels only: a question's context, its options' descriptions and its images never reach the owner there. The owner's usual terminal is about 100 columns, so the rich page of issues 0002 and 0004 is lost on it (owner's screenshot, 2026-12-09).

### Scope

- Below the floor, `ask` opens the pane, which the engine keeps open but undrawn, and waits; a status line reads that a question round is waiting and names `/question`.
- `/question` (registered `immediate`, so it runs while the turn is held) opens the pane: an open the owner asks for is placed at any width.
- The tool waits until the owner sends or closes the pane, as it does at 144 columns and up; the result is unchanged (ADR 0001).
- The native dialog path (`hooks/dialog.tsx`) is removed.

### Decision

- 2026-12-09, owner: a narrow terminal answers in the pane, opened with `/question`; the native dialog goes. Not taken: `/question` with the dialog kept as a fallback (two paths to keep); keeping the dialog (labels only, no context or image on a narrow terminal).
- Evidence, Claude Code 2.1.340, live probe at 100 columns (a throwaway mod, 2026-12-09): an unasked `$.ui.open({ wait: true })` resolves in 9 ms `{"isPlaced":false,"reason":"unasked below 144 columns (100 now)"}`; the pane stays open undrawn, and a slash command the owner typed opened it at once (96 body columns). The declarations 2.1.340 wrote (`HookBudget`) say a `tool.run` hook on a tool its own plugin registered has no budget ("it is that tool's body"), which lifts the 10 s cut that made issue 0001 fall back to the dialog (2.1.335). That no-budget wait is read from the declarations, not yet proved live.
- The ADR 0001 rule "where the pane cannot be shown the tool returns an error saying the pane is unavailable" still holds for a surface other than the terminal.

### Acceptance

- A1: below the floor, `ask` opens the pane undrawn, sets the status line naming `/question`, and asks no native dialog. Proof: `claude plugin test .`.
- A2: `/question` while a round waits opens the pane; answering and sending returns the answers, closing returns `cancelled: true`, as at 144 columns. Proof: `claude plugin test .`.
- A3: `/question` with no round waiting says so and opens nothing. Proof: `claude plugin test .`.
- A4: in herdr at 100 columns a live `ask` waits more than 10 s, `/question` opens the pane with the context and descriptions drawn, and the answer reaches the model. Proof: a live smoke recorded in Outcome.

### Plan

- S1: below the floor the round waits for `/question`, which opens the pane; the dialog path is removed | files: hooks/register.tsx, hooks/pane.tsx, hooks/dialog.tsx, tests/ask.test.tsx | after: none

### Outcome

- 2026-12-09, owner's live smoke on a narrow terminal (Claude Code 2.1.340): the status line named `/question`, the owner typed it, the pane opened with the context and descriptions drawn, and the answer reached the model. A4 holds.
