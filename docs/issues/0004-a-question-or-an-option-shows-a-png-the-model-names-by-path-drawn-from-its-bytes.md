---
type: Issue
title: A question or an option shows a PNG the model names by path, drawn from its bytes
description: "Optional image per question: an absolute PNG path read and drawn with Image { png }."
status: open
blocked_by: [0001]
timestamp: 2026-12-07T02:54:51Z
---

## 0004. A question or an option shows a PNG the model names by path, drawn from its bytes

A question can show a picture: the model names a PNG by its absolute path and the page draws it from its bytes.

### Scope

- Core schema gains `image`, an absolute path to a PNG, on a question and on an option.
- The adapter reads the file's bytes with `$.fs` and draws `Image` with `{ png }`, shrunk to the pane's width: the question's image under its context, and only the image of the option under the cursor, under that option.
- A missing or non-PNG file returns an error naming the field, such as `questions[i].image` or `questions[i].options[j].image`, before the pane opens.
- The pending pane draws the same images (issue 0002 Decision).

### Acceptance

- A1: a question with `image` draws it from its bytes, never `{ file }`. Proof: `claude plugin test .`.
- A2: a missing file returns an error naming the field. Proof: `claude plugin test .`.
- A3: in herdr with `CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1` the picture shows. Proof: a manual smoke recorded in Outcome.

### Decision

- 2026-12-09, owner: an option may carry its own `image`, and the page draws only the image of the option under the cursor, so moving from wireframe A to B shows one picture at a time. Not taken: an image on the question only; every option's image drawn under its option.

### Plan

- S2: a question's `image` read from its bytes and drawn with `{ png }` under the context; a missing or non-PNG file returns an error naming the field | files: core/round.ts, hooks/register.tsx, hooks/draw.tsx, tests/* | after: issue 0002 S1 | demo: a wireframe PNG in the pane inside herdr
- S3: an option's `image`, only the cursor option's drawn | files: hooks/draw.tsx, hooks/pane.tsx, tests/ask.test.tsx | after: S2 | demo: ↓ swaps wireframe A for B
