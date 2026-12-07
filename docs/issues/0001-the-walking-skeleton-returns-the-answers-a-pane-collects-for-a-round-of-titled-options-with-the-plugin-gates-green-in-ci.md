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
- Where the pane is not placed at once (a terminal narrower than the unasked-open floor: 144 columns, 110 once the owner opened the pane by hand), the round runs in the engine's own question dialog (`$.ui.ask`), one question at a time, with the question's place in the dialog's chip and the round's title drawn above it, and returns the same result.
- A surface other than the terminal, or none attached: the tool returns the "pane unavailable" error.

### Decision

- Notes, "other", skip and cancel are 0003; this skeleton returns `choice` answers only, and a closed pane returns `cancelled: true` with the choices made so far, since a wait must always end. Changes: none.
- An answer counts as given once the owner chose an option on its page or pressed Enter there, or sent from the summary with the page's preselected recommendation standing; a question with no `recommended` and no choice blocks sending, and the summary names it, so the result never carries an answer the owner did not give (constitution, Non-negotiables). A key or arrow that leaves the selection where it was records nothing. Changes: A2.
- A5 is the session's manual smoke in herdr, not the coder's slice. Changes: none.
- The test kit cannot raise `ui.key` (claude-code.d.ts `EventCalls['ui']` has no `key`; `$.ui.key` is not a function under `claude plugin test`), so the pane's key handling is a pure function tested by unit tests, and the hook's registered matcher and deferred act are proved by the herdr smoke in A5. Not taken: Buttons with `hotkey`, which take no Enter or arrow keys. Changes: none.
- A claimed round whose pane is gone and whose call is not in flight in this module instance is stale: a new `ask` takes it over. Changes: none.
- TypeBox reaches the mod as a pinned devDependency bundled by esbuild into one committed `core/vendor/typebox.mjs`, checked in CI against a fresh build, as `claude-mermaid-render` bundles its renderer (owner, 2026-12-07; ADR 0002). Not taken: the whole published build copied (1,102 files, 4.7 MB); dropping TypeBox for a validator of our own. Changes: none.
- The pane cannot be waited on from the tool below the unasked-open floor, proved live on 2026-12-07 at 80 columns: `$.ui.open({ wait: true })` resolves at once `{ isPlaced: false, reason: "unasked below 144 columns" }`; awaiting a module promise until `/question` is cut at 10 s (`HookFailure` timeout); answering `$.ui.ask` does not count as the owner asking. So a narrow terminal runs the round in the native dialog, one `$.ui.ask` per question with the recommended option first and marked, options beyond the dialog's four shown above it and reachable by typing their id under Other, and `/question`, its toast and the ready status are removed (owner, 2026-12-07). Not taken: an async contract where the answers arrive as a new message through `$.prompt.submit` (changes ADR 0001); an honest unavailable error on narrow terminals. Changes: Scope, A5.
- A hook failure is never reported as the unavailable error: the `.catch` answers with the failure's own kind and message. Changes: none.
- In the dialog, a typed reply names an option only when it names exactly one (by id or by exact label, spaces around it ignored); a reply naming none or several asks again, asking for the id; after three such replies to one question the tool returns an error naming the question and the answers given, never `cancelled`, which means the owner dismissed the dialog. A rejected `$.ui.ask` counts as a dismissal: the types name only a dismissal and a `-p` run, and a `-p` run never reaches the dialog because it attaches no surface (claude-code.d.ts `surfaces()`: empty in a plain -p run). Changes: none.

### Acceptance

- A1: a round of two questions returns `{ cancelled: false, answers: [{ id, choice }, ...] }` with the options pressed in the pane. Proof: `claude plugin test .`.
- A2: Enter on every page and on the summary returns each question's recommended option; a question with no recommendation and no choice blocks sending and the summary names it. Proof: `claude plugin test .`.
- A3: closing the pane before sending returns `cancelled: true` with the choices made so far. Proof: `claude plugin test .`.
- A4: an invalid round (one option, a duplicate id, a `recommended` naming no option) returns an error naming the field. Proof: `claude plugin test .`.
- A5: in herdr at 80 columns a round runs in the native dialog, one question each, Enter accepting the recommendation and the result as in A1 to A3; at 144 columns or more the pane opens by itself within 1 s and the real Enter and arrow keys drive it. Proof: a manual smoke recorded in Outcome.
- A6: `claude plugin validate .`, `claude plugin test .`, `se-gates check` and `living-docs check` pass locally and in CI.

### Plan

Probe first, before the pane's layout: (1) a mod that imports the vendored TypeBox from `core/vendor/` passes `claude plugin validate` and loads; if not, switch to the fallback in ADR 0002 and edit it; (2) whether a `tool.run` call inside the owner's turn counts as asked for `$.ui.open`, read from `isPlaced` in the smoke.
