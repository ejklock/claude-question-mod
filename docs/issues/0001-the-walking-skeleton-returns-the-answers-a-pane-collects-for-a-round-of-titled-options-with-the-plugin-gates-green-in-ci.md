---
type: Issue
title: The walking skeleton returns the answers a pane collects for a round of titled options, with the plugin gates green in CI
description: The model calls ask, a pane pages through the questions, and the tool returns the choices as JSON; proves the wait, the narrow open and the vendored TypeBox.
status: open
timestamp: 2026-12-07T02:54:51Z
---

## 0001. The walking skeleton returns the answers a pane collects for a round of titled options, with the plugin gates green in CI

The walking skeleton: the model calls `mcp__question-round__ask` with a round, a pane shows one page per question, and the tool returns the owner's answers as JSON. It proves the risky plumbing first: a `tool.run` hook waiting on `$.ui.open({ wait: true })`, a pane opened unasked below 144 columns, and the vendored TypeBox loading in the mod. Implements [ADR 0001](../adr/0001-the-ask-tool-takes-a-round-and-returns-one-structured-answer-per-question.md) and [ADR 0002](../adr/0002-a-harness-neutral-typescript-core-with-the-typebox-schema-as-its-one-source-serves-every-harness-adapter.md).

### Scope

- Plugin `question-round` laid out like the owner's other mods: `.claude-plugin/plugin.json` and `marketplace.json`, `hooks/hooks.json`, `hooks/register.tsx`, `tests/`, `tsconfig.json`, `package.json`, CI running `claude plugin validate .` and `claude plugin test .`.
- `core/`: the round schema in TypeBox (titles and options only; the rich fields arrive in 0002), validation with the field path, the answer builder.
- `hooks/`: the tool `ask` registered at `session.start` with `isDeferred: false`; a `tool.run` hook that validates, opens the pane with `wait: true` and returns the result.
- The pane: one page per question (title, options, the recommendation preselected and starred), ↑/↓ choose, Enter accepts and moves on, ←/→ page, a summary page that lists every answer and marks pages never opened, Enter there sends.
- `/question` opens a pending round; while the pane waits undrawn, a toast and the status line say `question round ready: /question`.
- A surface other than the terminal, or none attached: the tool returns the "pane unavailable" error.

### Decision

- Notes, "other", skip and cancel are 0003; this skeleton returns `choice` answers only, and a closed pane returns `cancelled: true` with the choices made so far, since a wait must always end.

### Acceptance

- A1: a round of two questions returns `{ cancelled: false, answers: [{ id, choice }, ...] }` with the options pressed in the pane. Proof: `claude plugin test .`.
- A2: Enter on every page and on the summary returns each question's recommended option. Proof: `claude plugin test .`.
- A3: closing the pane before sending returns `cancelled: true` with the choices made so far. Proof: `claude plugin test .`.
- A4: an invalid round (one option, a duplicate id, a `recommended` naming no option) returns an error naming the field. Proof: `claude plugin test .`.
- A5: in herdr at 140 columns, the first call shows the toast and status, `/question` opens the pane, and later calls open it by themselves at 110 columns or more within 1 s. Proof: a manual smoke recorded in Outcome.
- A6: `claude plugin validate .`, `claude plugin test .`, `se-gates check` and `living-docs check` pass locally and in CI.

### Plan

Probe first, before the pane's layout: (1) a mod that imports the vendored TypeBox from `core/vendor/` passes `claude plugin validate` and loads; if not, switch to the fallback in ADR 0002 and edit it; (2) whether a `tool.run` call inside the owner's turn counts as asked for `$.ui.open`, read from `isPlaced` in the smoke.
