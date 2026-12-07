---
type: Issue
title: A question shows a PNG the model names by path, drawn from its bytes
description: "Optional image per question: an absolute PNG path read and drawn with Image { png }."
status: open
blocked_by: [0001]
timestamp: 2026-12-07T02:54:51Z
---

## 0004. A question shows a PNG the model names by path, drawn from its bytes

A question can show a picture: the model names a PNG by its absolute path and the page draws it from its bytes.

### Scope

- Core schema gains `image`: an absolute path to a PNG.
- The adapter reads the file's bytes with `$.fs` and draws `Image` with `{ png }`, shrunk to the pane's width.
- A missing or non-PNG file returns an error naming `questions[i].image` before the pane opens.

### Acceptance

- A1: a question with `image` draws it from its bytes, never `{ file }`. Proof: `claude plugin test .`.
- A2: a missing file returns an error naming the field. Proof: `claude plugin test .`.
- A3: in herdr with `CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1` the picture shows. Proof: a manual smoke recorded in Outcome.
