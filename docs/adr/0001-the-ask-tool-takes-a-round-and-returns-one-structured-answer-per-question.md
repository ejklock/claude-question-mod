---
type: ADR
title: The ask tool takes a round and returns one structured answer per question
description: "The question tool's contract: a round of any size in, one JSON answer per question out, changed only additively."
owner: Evaldo Klock
status: Accepted
timestamp: 2026-12-07T02:54:38Z
---

# 0001. The ask tool takes a round and returns one structured answer per question

## Context

The `interview` skill in se-configs asks the owner rounds of decisions. The built-in `AskUserQuestion` takes at most four questions per call and two to four short labels per question, and the context, examples and recommendation stay in the chat, away from the controls. The model needs one call that carries a whole round and gets back an answer it can act on without parsing prose. The skill depends on this contract, and pi will implement it too, so changing it later breaks every caller (se-configs issue 0261; design interview, 2026-12-07).

## Decision

We will expose one tool, `ask` in the plugin `question-round` (`mcp__question-round__ask` on Claude Code), whose input is a round and whose result is JSON with one answer per question.

- Input: `{ title?, questions: [{ id, title, context?, options: [{ id, label, description?, image? }] (2 to 6), recommended?, image? | diagram? }] }`, any number of questions. `context` is Markdown; an option's `description` is plain text holding what the owner gets, by example, and its cost; `image` is an absolute path to a PNG, on a question or on an option; `diagram` is Mermaid source. Question ids are unique, option ids unique per question, and `recommended` names an option id. An invalid round returns an error naming the field, such as `questions[0].options`.
- Result: `{ cancelled, answers: [{ id, choice } | { id, other } | { id, skipped: true }] }`, each answer optionally with `note`. Closing the pane without sending returns `cancelled: true` with the answers given so far.
- Where the pane cannot be shown (a surface other than the terminal, no surface attached), the tool returns an error saying the pane is unavailable, so the model falls back to prose.
- The contract changes only additively (a new optional field); a breaking change needs a se-configs issue first.
- 2026-12-09, owner: one free-text `description` per option replaces the `example` and `consequence` this record first named; neither was ever implemented, and no caller in se-configs names them as fields (`rg` over se-configs), so the change breaks nobody. An option may carry its own `image` (issue 0004).

Rejected: plain text lines (`Q3: a – note`), which the model has to parse and which break on edge cases; multi-select in v1, which adds a UI mode and can arrive later as an optional `choices` field without breaking the contract; a cap of twelve questions, which contradicts issue 0261's "a round of any size"; decorating the built-in dialog, which keeps the four-question cap and allows twelve rows on the terminal; separate `example` and `consequence` fields per option (2026-12-09, owner chose one `description`).

## Consequences

**Easier / gained:**
- One call per round; the model reads ids, not prose.
- Partial answers survive a closed pane.

**Harder / accepted trade-offs:**
- The model must give stable, unique ids in every call.
- Any field rename is a coordinated change with se-configs.

**Follow-ups:**
- se-configs changes the `interview` skill to call the tool where it is listed (requested from the se-configs session, 2026-12-07).

## Verification

**Implementation impact:** the core's round schema and answer builder, and the tool's description in the Claude Code adapter.

**Verification criteria:**
- `claude plugin test .` holds a test per result form: choice, other, skipped, note and cancelled with partial answers.
- A test sends an invalid round (one option, a duplicate id, an unknown `recommended`) and gets an error naming the field.
