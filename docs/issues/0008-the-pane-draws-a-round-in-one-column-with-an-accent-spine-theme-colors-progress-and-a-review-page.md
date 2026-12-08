---
type: Issue
title: The pane draws a round in one column with an accent spine, theme colors, progress and a review page
description: "Visual redesign of the pane: one column, an accent spine on the cursor, theme colors, a progress bar, a review page and pointer input."
status: open
timestamp: 2026-12-07T13:56:33Z
---

## 0008. The pane draws a round in one column with an accent spine, theme colors, progress and a review page

The pane works but reads as a prototype: raw text against the borders, no hierarchy or color, one column at any width. The owner asked for an elegant, fluid pane that uses the screen (2026-12-07). The answer contract does not change.

### Scope

- Question page, one column at every width: a header with the round title and a `Progress` bar labelled "Answered" with `answered / total`, then the place line and the question.
- One blank row below the question title, then each option on its own line, one blank row apart: a `▌` spine in the accent before the option under the cursor, `●` for the choice and `○` for the others, the recommended one followed by an italic "recommended".
- Colors from the person's theme keys: accent `suggestion`, answered `success`, missing `warning`, text a person reads in the default foreground; the rows above the narrow-terminal dialog use the same keys.
- Input: the arrows move the cursor without choosing; Enter chooses the option under the cursor and advances, 1–6 picks and advances, a click on an option picks it, hover lights an option.
- Footer: a blank row, `← Back` and a highlighted primary `Next →` on the right, a blank row, then one line of shortcuts.
- Summary, "Review your answers": two aligned columns, the question's short title and the answer in bold, a missing answer `— not answered` in `warning`; a click on a row returns to that question; a primary Send enabled only when every question is answered, and a secondary Back.
- The pane asks for 120 columns; the engine docks it at most 45% of the terminal.

### Decision

- 2026-12-07, owner's design round: a `Progress` bar with `n / total` over step dots; the theme's keys over a fixed hex palette (follows light and dark themes); keyboard, digits, hover and click over keyboard only; Back and Next buttons with a shortcut line over the shortcut line alone; a summary with highlighted, clickable answers over today's summary in color; a wide pane over the engine's default width.
- 2026-12-07, the width: the owner chose about 60% of the screen, but the engine docks a pane at most 45% of the terminal's columns (`$.ui.open` › `columns`, claude-code.d.ts 2.1.335), and no `tool.run` input says the terminal's width. The open asks for 120 columns, so the dock opens at the engine's ceiling up to 120 (290 columns → 120, 160 → 72); this needs no hook to learn the width. Rejected: recording `e.viewport.columns` from a pass-through render hook, or reopening from the Pane's render, both a new hook site for the same result under the 45% ceiling. The two columns therefore show from a terminal of about 223 columns.
- Next on a page is accept (Enter's action); the page's forward and summary buttons are gone, the right arrow and End keep them; S2's clickable list rows give the direct jump.
- The native dialog of a narrow terminal stays the engine's; only the twelve rows above it take the palette.
- 2026-12-07, owner: the mod stays TypeScript, over a Rust core compiled to WebAssembly behind a TypeScript shim (`$.wasm.compile` exists in 2.1.335) and over WebAssembly only where a measurement asks. Measured: the render takes 0–1 ms and the mod 50–100 ms a round, mostly engine calls (memory observation 23037); the drawing is the engine's elements either way, so the redesign gains nothing from it.
- 2026-12-07, owner after the first live look (pane at 290 columns): the orange accent (`claude`) is out and the text must read better. The accent is `suggestion` (lilac-blue, the family of the primary button and the pane's own border), over `planMode` teal, `success` green (already marks answered questions) and no color with bold only. Content text (the list, the place line, the summary's titles) is the terminal's default foreground, never `subtle`; the question title is bold; the shortcut line shows its keys in the accent and its words in the default foreground; the `Progress` element's label reads "Answered" (the engine refuses a `Progress` without a non-blank label: "JSX element <Progress> needs label, a string", 2.1.335), so the header reads "Answered 1 / 4"; not taken: a bar drawn from Boxes, a new header structure for one word. The terminal's font is the person's; the pane controls only color, contrast and weight.
- 2026-12-07, owner after reference research (huh and bubbles from charmbracelet, lazygit, the opencode and Claude Code question dialogs; no Claude Code mod with a form pane was found): options drop their bordered cards for an accent spine, a `▌` in `suggestion` before the option under the cursor, with `●`/`○` marking the choice so the page reads without color, and one blank row between options (one accent per screen; the engine's `Box` has no one-sided border, so the spine is a character). Not taken: keeping the cards. The progress stays the `Progress` bar with `n / total`, over a step rail (`✓ ✓ • ○`). The summary becomes "Review your answers": two aligned columns, the question's short title in the default foreground and the answer bold, a missing one `— not answered` in `warning`, a primary Send and a secondary Back; not taken: today's one-line rows. The recommended option carries the word "recommended" in italic after its label, over the ★.
- 2026-12-07, owner at the second live look (pane at 120 columns): one column at every width; the question list beside the question goes, the `Progress` bar and the place line carry where the person is. Not kept: the two responsive columns chosen in the first design round. The footer gets room: a blank row above the Back and Next buttons and one between the buttons and the shortcut line.
- 2026-12-07, owner at the third live look (pane at 120 columns): the options sat glued to the question title, so one blank row separates the title from the first option. The arrows move the cursor without choosing: Enter, a digit or a click choose, so a question without `recommended` stays unanswered until the person confirms and the review can mark it missing. Not kept: the cursor as the choice, which answered a question on the first arrow press and left Send's refusal almost unreachable (the live smoke sent a round whose last question the person meant to leave blank).
- 2026-12-08, the presses: the engine's `Button` raises one `onPress` for its click and for its `hotkey` (claude-code.d.ts 2.1.335, `ButtonProps`), so a click on an option and its digit do the same: pick it and advance. Not taken: a digit through `ui.key` apart from the click, two paths for one press. The right arrow and End still move without choosing, so a question can be left blank for the review to mark; the cursor rests on the choice, else the recommendation, else the first option, each time a page opens.

### Acceptance

- A1: the page and the summary draw one column at every width, with no question list beside them, and the footer has a blank row above the buttons and one above the shortcut line. Proof: `claude plugin test .`.
- A2: the option under the cursor carries the accent spine, the choice is marked by ● apart from color, the recommended option says so in words, and no label is cut. Proof: `claude plugin test .`.
- A3: a digit picks its option and advances; a click on an option picks it. Proof: `claude plugin test .`.
- A4: the summary marks a missing answer and refuses Send until all are answered; a click on a row opens its question. Proof: `claude plugin test .`.
- A5: a live smoke at 290 columns and at 120 columns, with screenshots, shows the layout and colors. Proof: the owner's screenshots.
- A6: the pane asks for 120 columns, which the engine caps at 45% of the terminal, and enough rows for every row a page or the summary draws. Proof: `claude plugin test .`.

### Plan

- S1: the question page and the summary draw the new layout: header with title, Progress bar and n / total; from 100 body columns the question list beside the question, one column below; options as bordered cards, the selected in the accent; Back and Next buttons with a shortcut line; theme colors; the pane asks for 120 columns, which the engine caps at 45% of the terminal, and for every row it draws | files: hooks/pane.tsx, hooks/draw.tsx (new), hooks/register.tsx, tests/ask.test.tsx | after: none
- S1b: the pane reads clearly: accent `suggestion` in place of `claude`, content text in the default foreground, the question title bold, shortcut keys in the accent, no "Progress" label | files: hooks/draw.tsx, tests/ask.test.tsx | after: S1
- S1c: options as an accent spine with ●/○ and an italic "recommended" in place of cards; the summary as "Review your answers" in two aligned columns | files: hooks/draw.tsx, hooks/register.tsx, tests/ask.test.tsx | after: S1b
- S1d: one column at every width (the question list removed) and a roomier footer | files: hooks/draw.tsx, hooks/register.tsx, tests/ask.test.tsx | after: S1c
- S1e: one blank row between the question title and the first option | files: hooks/draw.tsx, hooks/register.tsx, tests/ask.test.tsx | after: S1d
- S2a: the arrows move the cursor without choosing; Enter, a digit or a click pick and advance; a blank question blocks Send | files: hooks/pane.tsx, hooks/draw.tsx, types/index.d.ts, tests/ask.test.tsx | after: S1e
- S2b: hover lights an option; a click on a review row opens its question | files: hooks/pane.tsx, hooks/draw.tsx, tests/ask.test.tsx | after: S2a
- S3: the rows above the narrow-terminal dialog use the theme's keys | files: hooks/dialog.tsx, tests/ask.test.tsx | after: S2b
