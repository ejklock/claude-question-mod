---
type: Issue
title: The model queues questions in a pending pane without waiting, and each answer reaches it as it is given
description: A pending pane where the model queues questions without waiting; each answer is pushed back as the owner gives it.
status: open
timestamp: 2026-12-08T21:59:53Z
---

## 0009. The model queues questions in a pending pane without waiting, and each answer reaches it as it is given

## The model queues questions in a pending pane without waiting, and each answer reaches it as it is given

`ask` holds the turn until the owner answers the round. The owner asked (2026-12-08) for a pending pane: the model queues questions that stay listed beside the chat, the turn goes on, and the owner answers them when they choose.

### Scope

- `queue` adds questions to the pending queue, stores them in the plugin's state and returns at once with their ids.
- A pending pane, opened without `wait` and without focus, lists the open questions; the owner answers or dismisses any of them in any order.
- Each answer or dismissal is pushed to the model as it is given; `pending` rereads the queue and withdraws questions.
- `/pending` opens the pane; a status line under the prompt counts the open questions.
- `ask` and its contract stay as they are (ADR 0001); the pending pane is a pane of its own.

### Decision

- 2026-12-08, owner: each answer is pushed to the model with `$.prompt.submit({ text, wait: false })`, which enters the running turn at its next step or starts a turn when the session is idle (claude-code.d.ts, `PromptSubmitArgs.wait`), plus a `pending` tool the model calls to reread the queue (after a compaction, for one). The owner's press on the plugin's element counts as the owner's act (`PromptSubmitArgs`). This amends rule 2 of `AGENTS.md` ("the result of `ask` is the only channel back to the model"); `docs/constitution.md` line 61 still holds, since nothing rewrites the prompt. Not taken: pull only (no rule changes, but the model must remember to look), and answers riding as `context` on the owner's next typed prompt (a `prompt.submit` hook, which amends the constitution).
- 2026-12-08, owner: a queued question's options are optional: with options the owner picks one (and `recommended` preselects it, as in `ask`); without, the owner types the answer in an `Input`. Not taken: options only (no open question possible), free text only (no recommendation).
- 2026-12-08, owner: the queue is written with `$.state.set(..., { lasts: "transcript" })`, so open questions come back when the conversation is resumed; the state is outside the model's context, so a `/compact` loses none of it. Not taken: session memory only.
- 2026-12-08, owner: the model withdraws a question that no longer matters with `pending({ withdraw: [ids] })`; it leaves the pane. Not taken: only the owner removes questions.
- 2026-12-08, owner: a Dismiss button removes a question without an answer and pushes `{ id, dismissed: true }`. Not taken: answering is the only way out.
- 2026-12-08, owner: while an `ask` round is open the pending pane closes, and it reopens when the round ends; the queue keeps every question meanwhile. Not taken: both panes open at once, which rests on a placement of two panes the API does not document.
- 2026-12-08, owner: a status line (`$.ui.status`) reads "N pending questions · /pending" while the queue holds any, and the command `/pending` (`$.command.register`, `immediate`) opens the pane. An open the person asks for is placed at any width; an open from the tool is placed only from 144 columns, 110 once the person has opened one (claude-code.d.ts, `$.ui.open`). Not taken: leaving the pane undrawn until the terminal widens.
- 2026-12-08, owner: each answer is pushed on its own, as it is given. Not taken: a batch sent by a Send button (the owner may forget to send), answers given within 3 s joined in one message (a timer for little gain).
- The tools are named `queue` and `pending` (`mcp__question-round__queue`, `mcp__question-round__pending`). The pushed text is framed as the plugin's message (no `asUser`) and carries one JSON answer: `{ "pending_answer": { "id": "bucket", "choice": "eu" } }`, with `text` for a typed answer and `dismissed: true` for a dismissal. Question ids are unique among the open questions; a repeated id is refused naming it. The queue holds at most 20 open questions. The pane opens at the first `queue` call, drops a question once answered, dismissed or withdrawn, and closes when the queue is empty.
- 2026-12-08, owner after the live smoke: the pending pane takes the `ask` pane's style (issue 0008) as a list, every open question in one column: a "Pending · N open" header, the focus hint while the pane lacks the keyboard, the `▌` spine in `suggestion` on the cursor (not on the recommended option, as S1a drew it), `●`/`○` for the preselected option with "recommended" in italic, one blank row between options, the arrows moving across the questions, Enter or a digit picking, and the shortcut line with its keys in the accent. The drawing pieces both panes use move out of `hooks/draw.tsx` into one place both import. Not taken: one question per page with `Progress` and Back and Next, which hides the other open questions. The style comes before S1b, so Dismiss is drawn in it from the start.
- 2026-12-09, session: the pending pane's keys are decided by pure functions exported from `hooks/queue.tsx` (the key's action, the cursor's move, the pick under the cursor, the cursor after a pick), tested directly, as `hooks/pane.tsx` does with `step` and `paneKeyAction`; the `ui.key` hook that calls them stays untested, since the test kit has no `$.ui.key` for a Pane (claude-code/testing 2.1.340). Not taken: driving the captured hook with a stub `$` (heavier, tests a stub).
- 2026-12-09, session: after a pick of the question under the cursor, the cursor rests on the recommended option, else the first, of the question now at that index (clamped to the last); after a click on another question, the cursor stays on the option it was on. A queue with no open question keeps no cursor, so the next question queued starts on its recommended option, else its first; a refused push puts the question back with the cursor from before the pick. The row count of a wrapped title reuses the wrap count of `hooks/scrollbar.tsx`, exported rather than copied.
- 2026-12-09, session: S1b splits into three slices, one behavior each: Dismiss (S1b), `pending` with withdraw (S1d), the queue kept with the transcript (S1e).
- 2026-12-09, session: each question ends with a `Dismiss` button on its own row, a blank row below its last option; the key `d` dismisses the question under the cursor (the hotkey only on that question's button, as the digits), and the shortcut line adds `d dismiss`. The cursor moves over options only. A refused dismissal puts the question back with a toast, as a refused pick does. Not taken: a Dismiss row the cursor can rest on (one more stop per question for the arrows).
- 2026-12-09, session: `pending` returns one JSON text `{"open":[…the open questions as queued],"answered":[{"id","choice"} or {"id","dismissed":true}, …]}`, `answered` holding the answers that reached the model in the order given, the 100 most recent; an answer whose push was refused leaves it again, a withdrawn question is not an answer. `pending({ withdraw: [ids] })` takes those questions out and returns the same text after; an id that is not open is refused naming it and nothing is withdrawn. A pane that fails to close after a withdrawal emptied the queue is told to the owner in a toast, and the call still returns its text, since the withdrawal stands.
- 2026-12-09, session: every write of the queue passes `lasts: "transcript"` (the last write decides whether the value comes back, claude-code.d.ts `StateSetOptions.lasts`), and when a kept queue with open questions comes back the pending pane opens again on the terminal.
- 2026-12-09, session: the pane reopens from the kept queue at every `session.start` (the event carries no `source`) and from the `state.set` the engine raises when the kept value comes back after `session.end` inside one process; a `session.start` with an empty queue closes a pending pane still placed, and a `session.end` with reason `clear` closes it, since `/clear` fires no `session.start` (claude-code.d.ts `SessionEndInput.reason`). The engine-raised return is proved by the owner's live `--resume` smoke only: the test kit cannot raise it.
- 2026-12-09, session: the kept queue is checked on every read, since the transcript file it comes back from can be edited (claude-code.d.ts `StateSetOptions.lasts`: "check it"): a question that breaks the `queue` rules is dropped, a repeated id keeps the first, at most 20 stay open, a malformed answer entry or cursor is dropped, and a value that is not a queue reads as empty. Not taken: refusing the whole kept queue on one bad entry (loses the valid questions).
- 2026-12-09, session: a question without options draws a one-row `Input` under its title and takes no cursor position; the owner reaches it by a click or the focus ring, its Dismiss has no `d`, and a blank text is not sent. While the ring rests on the `Input` of an open typed question (recorded from `ui.focus`, since `ui.key` does not name the focused element: claude-code.d.ts `UiKeyInput`), the pane's key hook lets up, down and Enter through, so Enter submits the field and never picks the option under the cursor. `options: []` is refused: absent means typed. Not taken: dropping Enter from the list while a typed question is open (Enter on the list would stop picking).
- 2026-12-09, session: the engine keeps one status line per plugin (claude-code.d.ts `$.ui.status`: "One per plugin"), which the `ask` round also uses while its pane waits to be drawn. While a round is held the round owns the line and the pending count is not written; the round's start takes the count off the line and its end writes it again (or leaves the line clear when nothing is open). `/pending` is an asked open, placed at any width as `/question`'s is (claude-code.d.ts `$.ui.open`), but without `focus`, so the owner keeps typing in the prompt; while a round is held it says the questions wait for the round's end instead of opening. Not taken: joining both texts in one line (two meanings in one place).

### Open questions

- Settled 2026-12-08 by the owner's live smoke: `queue` returns at once; a pick with the session idle starts a turn with the answer; a pick while a turn runs enters that turn at its next step; the option picked is the one that comes back.

### Acceptance

- A1: `queue` returns at once with the ids and the turn goes on; a repeated id, a 21st open question or an invalid question returns an error naming the field. Proof: `claude plugin test .`.
- A2: picking an option, typing an answer or pressing Dismiss pushes one framed message with the JSON answer and removes the question from the pane. Proof: `claude plugin test .`; live smoke with a turn running and with the session idle.
- A3: `pending` returns the open questions and the answers given; `pending({ withdraw })` removes them from the pane. Proof: `claude plugin test .`.
- A4: the queue comes back after `--resume`. Proof: live smoke.
- A5: an `ask` round closes the pending pane and its end reopens it with the same questions. Proof: `claude plugin test .`.
- A6: the status line counts the open questions; `/pending` opens the pane at 80 columns. Proof: `claude plugin test .`; live smoke at 80 columns.
- A7: rule 2 of `AGENTS.md` names the pushed answers as the second channel back. Proof: `git diff AGENTS.md`.

### Plan

- S1a (done, 3310f6e): `queue` returns at once and opens the pending pane; picking an option pushes the answer and drops the question; a push the engine drops or refuses puts the question back with a toast; rule 2 of `AGENTS.md` | after: none
- S1c (done, d4f32e1): the pending pane draws a list in the `ask` pane's style and takes the keyboard (cursor spine across questions, Enter or a digit picks, focus hint, header, shortcut line) | files: hooks/look.tsx, hooks/draw.tsx, hooks/pane.tsx, hooks/queue.tsx, hooks/scrollbar.tsx, types/index.d.ts, tests/queue.test.tsx | after: S1a
- S1b (done, e9c5e4c): a Dismiss button takes a question out without an answer and pushes `dismissed: true` | files: core/queue.ts, hooks/queue.tsx, tests/queue.test.tsx | after: S1c
- S1d (done, 86712a5): `pending` rereads the open questions and the answers given, and withdraws questions | files: core/queue.ts, hooks/queue.tsx, hooks/register.tsx, types/index.d.ts, tests/queue.test.tsx | after: S1b
- S1e (done, bed73a5): the queue is kept with the transcript and the pane reopens on a resume | files: core/queue.ts, hooks/queue.tsx, hooks/register.tsx, tests/queue.test.tsx | after: S1d
- S2 (done, c180975): a question without options takes a typed answer | files: core/queue.ts, hooks/queue.tsx, types/index.d.ts, tests/queue.test.tsx | after: S1e
- S3 (done, d416afb): an `ask` round closes the pending pane and its end reopens it | files: hooks/register.tsx, hooks/queue.tsx, tests/queue.test.tsx | after: S1a
- S4: a status line counts the open questions and `/pending` opens the pane | files: hooks/queue.tsx, hooks/register.tsx, tests/queue.test.tsx, tests/ask.test.tsx (the command-registration assertion only) | after: S1a
