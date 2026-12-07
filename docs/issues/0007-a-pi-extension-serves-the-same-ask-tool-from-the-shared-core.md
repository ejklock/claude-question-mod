---
type: Issue
title: A pi extension serves the same ask tool from the shared core
description: The pi adapter registers ask with the core's TypeBox schema and draws the round with pi's TUI, returning the same result.
status: open
blocked_by: [0003]
timestamp: 2026-12-07T02:54:51Z
---

## 0007. A pi extension serves the same ask tool from the shared core

pi gets the same question tool: a pi extension registers `ask` with the core's TypeBox schema and draws the round with pi's TUI, returning the same result as the Claude Code adapter.

### Scope

- `pi/`: an extension that calls `pi.registerTool` with the core's schema and draws the pages with `ctx.ui.custom` (or `ctx.ui.select` and `ctx.ui.input`).
- Same result contract as ADR 0001; images as pi's TUI allows, checked against the pi 1.6.0 extensions guide first.

### Acceptance

- A1: in pi, a round returns the same JSON as the Claude Code adapter for the same presses. Proof: a test against the core plus a manual smoke recorded in Outcome.
- A2: `core/` is unchanged by the adapter except for additive fields. Proof: the diff.
