# claude-question-mod

A Claude Code mod, the plugin `question-round`, whose tool `ask` shows the owner a whole round of decisions in a pane and returns one answer per question; origin se-configs issue 0261. A harness-neutral TypeScript core in `core/` (the round's TypeBox schema, validation, answer shape) with the Claude Code adapter in `hooks/` and a pi adapter later in `pi/`.
Goals: a round of any size answered in one pane, with context, examples and an image per question, returned as structured JSON. Non-goals: surfaces other than the terminal in v1, decorating the built-in `AskUserQuestion`, editing the se-configs `interview` skill.

Start at the [Constitution](docs/constitution.md); the contract is [ADR 0001](docs/adr/0001-the-ask-tool-takes-a-round-and-returns-one-structured-answer-per-question.md), the core is [ADR 0002](docs/adr/0002-a-harness-neutral-typescript-core-with-the-typebox-schema-as-its-one-source-serves-every-harness-adapter.md), the work is in [docs/issues](docs/issues/index.md).

## Commands

| Task | Command |
|---|---|
| Validate manifest and hooks module | `claude plugin validate .` |
| Test the mod | `claude plugin test .` |
| Gate | `se-gates check` |
| Docs gate | `living-docs check` |

## The reference feature

`hooks/register.tsx` becomes the reference once issue 0001 lands: the tool registered at `session.start`, served by `tool.run`, and the pane drawn by `ui.render`, all importing the round from `core/`. Until then the layout follows `../claude-image-mod`.

## Constraints the gate cannot check

1. An image is drawn from its bytes (`{ png }`), never `{ file }`: herdr drops a picture named by file.
2. No network, and no hook rewrites another tool's input or output or the prompt: two channels reach the model, the result of a tool call and the answers the pending pane pushes with `$.prompt.submit` (issue 0009).
3. The answer contract changes only additively; a breaking change needs a se-configs issue first: the `interview` skill calls this tool.
4. Read the type declarations the installed build writes beside the mod once a session loads it before using a mods API call: the API is early access and changes between releases.

## Artifacts

Code, comments, docs and commits are in English. Diagrams are Mermaid.

## Living Docs

```
enforcement: guided
onboarded: 2026-12-07
```

`living-docs check` runs in the pre-commit hook and must pass; numbering, frontmatter and index rows are CLI-owned.

## Commit authorship

Git `Author` is `Evaldo Klock <neto.nemesis@gmail.com>`.
