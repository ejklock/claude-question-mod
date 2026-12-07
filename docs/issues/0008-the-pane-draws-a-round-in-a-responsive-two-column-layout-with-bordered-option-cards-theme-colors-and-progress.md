---
type: Issue
title: The pane draws a round in a responsive two-column layout with bordered option cards, theme colors and progress
description: "Visual redesign of the pane: two responsive columns, bordered option cards, theme colors, a progress bar, pointer input and a clickable summary."
status: open
timestamp: 2026-12-07T13:56:33Z
---

## 0008. The pane draws a round in a responsive two-column layout with bordered option cards, theme colors and progress

The pane works but reads as a prototype: raw text against the borders, no hierarchy or color, one column at any width. The owner asked for an elegant, fluid pane that uses the screen (2026-12-07). The answer contract does not change.

### Scope

- Question page: a header with the round title, a `Progress` bar and `answered / total`; from 100 body columns a left column listing the questions (✓ answered, ▸ current, then Summary & send) and the current question on the right; below 100 columns one column.
- Each option a card with a round border; the selected card's border in the theme's accent; the recommended option starred.
- Colors from the person's theme keys: accent `claude`, answered `success`, missing `warning`, hints `subtle`; the rows above the narrow-terminal dialog use the same keys.
- Input: arrows and Enter as now, 1–6 picks and advances, hover lights a card, a click on a card picks it.
- Footer: `← Back` and a highlighted primary `Next →` on the right, then one dim line of shortcuts.
- Summary: per question the title dim and the answer in the accent, a missing one in `warning`; a click returns to that question; `Send` is enabled only when every question is answered.
- The pane asks for 120 columns; the engine docks it at most 45% of the terminal, so the list beside the question shows from a terminal of about 223 columns.

### Decision

- 2026-12-07, owner's design round: two responsive columns over one polished column (chosen to use wide screens and show the round's progress); option cards with borders over an accent bar with a tinted row (owner's choice against the recommendation: it costs three rows per option, so the pane's rows grow with the option count) and over a colored radio alone; a `Progress` bar with `n / total` over step dots; the theme's keys over a fixed hex palette (follows light and dark themes); keyboard, digits, hover and click over keyboard only; Back and Next buttons with a shortcut line over the shortcut line alone; a summary with highlighted, clickable answers over today's summary in color; a wide pane over the engine's default width.
- 2026-12-07, the width: the owner chose about 60% of the screen, but the engine docks a pane at most 45% of the terminal's columns (`$.ui.open` › `columns`, claude-code.d.ts 2.1.335), and no `tool.run` input says the terminal's width. The open asks for 120 columns, so the dock opens at the engine's ceiling up to 120 (290 columns → 120, 160 → 72); this needs no hook to learn the width. Rejected: recording `e.viewport.columns` from a pass-through render hook, or reopening from the Pane's render, both a new hook site for the same result under the 45% ceiling. The two columns therefore show from a terminal of about 223 columns.
- Next on a page is accept (Enter's action); the page's forward and summary buttons are gone, the right arrow and End keep them; S2's clickable list rows give the direct jump.
- The native dialog of a narrow terminal stays the engine's; only the twelve rows above it take the palette.
- 2026-12-07, owner: the mod stays TypeScript, over a Rust core compiled to WebAssembly behind a TypeScript shim (`$.wasm.compile` exists in 2.1.335) and over WebAssembly only where a measurement asks. Measured: the render takes 0–1 ms and the mod 50–100 ms a round, mostly engine calls (memory observation 23037); the drawing is the engine's elements either way, so the redesign gains nothing from it.

### Acceptance

- A1: from 100 body columns the page draws the question list beside the question; below 100, one column. Proof: tests mounting the pane at 99 and 100 columns.
- A2: each option is a bordered card, the selected one in the accent color, and no label is cut. Proof: `claude plugin test .`.
- A3: a digit picks its option and advances; a click on a card picks it. Proof: `claude plugin test .`.
- A4: the summary marks a missing answer and refuses Send until all are answered; a click on a row opens its question. Proof: `claude plugin test .`.
- A5: a live smoke at 290 columns and at 120 columns, with screenshots, shows the layout and colors. Proof: the owner's screenshots.
- A6: the pane asks for 120 columns, which the engine caps at 45% of the terminal, and enough rows for a whole page of cards. Proof: `claude plugin test .`.

### Plan

- S1: the question page and the summary draw the new layout: header with title, Progress bar and n / total; from 100 body columns the question list beside the question, one column below; options as bordered cards, the selected in the accent; Back and Next buttons with a shortcut line; theme colors; the pane asks for 120 columns, which the engine caps at 45% of the terminal, and for every row it draws | files: hooks/pane.tsx, hooks/draw.tsx (new), hooks/register.tsx, tests/ask.test.tsx | after: none
- S2: a digit picks its option and advances, hover lights a card, a click on a summary row opens its question, Send is refused until every question is answered | files: hooks/pane.tsx, hooks/draw.tsx, tests/ask.test.tsx | after: S1
- S3: the rows above the narrow-terminal dialog use the theme's keys | files: hooks/dialog.tsx, tests/ask.test.tsx | after: S2
