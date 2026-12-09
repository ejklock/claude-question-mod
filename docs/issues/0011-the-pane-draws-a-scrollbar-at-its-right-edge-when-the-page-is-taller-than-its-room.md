---
type: Issue
title: The pane draws a scrollbar at its right edge when the page is taller than its room
description: A one-column scrollbar at the pane's right edge, its thumb placed by the engine's scroll window, when the page is taller than the body.
status: closed
timestamp: 2026-12-09T19:36:34Z
---

## 0011. The pane draws a scrollbar at its right edge when the page is taller than its room

## The pane draws a scrollbar at its right edge when the page is taller than its room

A page with a context and long descriptions can be taller than the room the pane gets, above all inline on a narrow terminal; the engine scrolls the body but draws no scrollbar (no scrollbar element in the 2.1.340 declarations), so the owner cannot see that more lies below, nor where the window stands (owner's screenshot, 2026-12-09).

### Scope

- When the tree is taller than the body, a one-column track `│` at the right edge of the `ask` pane, with a thumb `┃` whose length and place follow the window over the tree.
- The pane's render props carry the window (`scroll.offset`, `scroll.bodyRows`); a person's scroll asks the render again, so the bar is drawn inside the window it sits in.
- No bar when the tree fits.

### Decision

- 2026-12-09, owner: a scrollbar at the right edge. Not taken: "↑ more" / "↓ more" lines (no sense of where or how much); deferring it.
- The engine moves the window itself without a new render in a few cases (an end followed, a clamp, a held element kept in view: `SiteScroll.offset`), so the bar may trail one render there; accepted.

### Acceptance

- A1: a page taller than the body draws a track at the right edge and a thumb inside the visible window, its length `bodyRows² / contentRows` (at least one row) and its place proportional to `offset / (contentRows − bodyRows)`. Proof: `claude plugin test .`.
- A2: a page that fits draws no bar and no extra column. Proof: `claude plugin test .`.
- A3: in herdr on a narrow terminal the thumb moves as the owner scrolls. Proof: a live smoke recorded in Outcome.

### Plan

- S1: the scrollbar on the `ask` pane | files: hooks/pane.tsx, hooks/scrollbar.tsx, tests/ask.test.tsx | after: none

### Outcome

- 2026-12-09, owner's live smoke on a narrow terminal: the bar showed at the right edge and its thumb followed the scroll. A3 holds.
