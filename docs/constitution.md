---
type: Constitution
title: claude-question-mod Constitution
description: "Scope and non-negotiables of claude-question-mod (plugin question-round): a question tool whose pane shows a whole round of decisions and returns one answer per question."
status: Draft
timestamp: 2026-12-07T02:54:51Z
---

# claude-question-mod Constitution

## Product

claude-question-mod (the plugin `question-round`) gives the model a question tool, `ask`, that shows a whole round of decisions in a pane beside the chat: any number of questions, each with a title, Markdown context, two to six options with a concrete example and a consequence, a recommendation and an optional image, and returns one structured answer per question. It serves the owner answering design interview rounds in Claude Code, in Ghostty behind herdr, where the built-in question tool caps a call at four questions with short labels and leaves the context in the scrolling chat. Origin: se-configs issue 0261.

## Scope Boundaries

**In scope:**

- A model-callable tool `ask` (`mcp__question-round__ask`) whose input is a round and whose result is one answer per question ([ADR 0001](adr/0001-the-ask-tool-takes-a-round-and-returns-one-structured-answer-per-question.md)).
- A harness-neutral TypeScript core (the round's schema, its validation, the answer shape) with a Claude Code adapter first and a pi adapter second ([ADR 0002](adr/0002-a-harness-neutral-typescript-core-with-the-typebox-schema-as-its-one-source-serves-every-harness-adapter.md)).
- On Claude Code, the terminal surface: a pane, one page per question and a summary page, driven by the keyboard.
- An image per question: a PNG named by an absolute path and drawn from its bytes, or Mermaid source drawn as a Unicode card.
- Distribution like the owner's other mods: the public repository `ejklock/claude-question-mod` with its own plugin marketplace.

**Explicitly out of scope:**

- The desktop app, VS Code and mobile in v1: there the tool answers that the pane is unavailable and the model falls back to prose.
- Decorating the built-in `AskUserQuestion` dialog.
- Changing the `interview` skill: se-configs owns it and calls this tool where it is listed.
- opencode, Codex and antigravity adapters (unverified).

**Phase boundaries:**

- Phase 1: a walking skeleton that proves the tool waits on the pane and returns the answers (issue 0001).
- Phase 2: rich content, notes and cancel, PNG, Mermaid, then release 0.1.0 (issues 0002 to 0006).
- Phase 3: the pi adapter (issue 0007).

## Data model

```mermaid
classDiagram
  Round "1" *-- "1..*" Question
  Question "1" *-- "2..6" Option
  Question "1" --> "0..1" Picture : image or diagram
  Result "1" *-- "0..*" Answer
  Answer --> Question : id
  class Round { title }
  class Question { id; title; context; recommended }
  class Option { id; label; example; consequence }
  class Result { cancelled }
  class Answer { id; choice | other | skipped; note }
```

Question ids are unique within a round, option ids within a question, and `recommended` names one of the question's option ids. Every answer names a question of the round it answers.

## Non-negotiables

- The result carries only answers the owner gave in the pane: an answer exists for a question only when the owner chose, typed or skipped it there, or accepted its preselected recommendation on the page or the summary.
- The tool call always ends: sending, closing the pane, an aborted turn or an unloaded plugin each resolve the wait.
- No network: no question, image or answer leaves the machine.
- No hook rewrites another tool's input or output, or the prompt.
- An image is drawn from its bytes (`{ png }`), never from a file name, which herdr drops.
- The answer contract changes only additively; a breaking change needs a se-configs issue first.
- Every artifact in the repository (code, docs, commits) is in English; the conversation follows the owner's language.
- Diagrams are Mermaid.

## Amendment Log

Amendments are appended here as `## Amendment N — YYYY-MM-DD: summary`; the sections above are not edited once ratified.

## Amendment 1 — 2026-12-09: an option carries a description and may carry an image

The owner chose (issues 0002 and 0004, ADR 0001): an `Option` is `{ id; label; description; image }`, where `description` is plain text holding what the owner gets, by example, and its cost, replacing `example` and `consequence`; and the scope's "an image per question" becomes an image per question or per option, the page drawing only the image of the option under the cursor. The pending pane (`queue`, issue 0009) shares the question schema and draws the same fields.
