# Review guide: claude-question-mod

The reviewer reads this file first; the session's project guide never loads it.

## What failure looks like here

The result of `ask` carries an answer the owner did not give: an id mapped to the wrong question or option, or a preselected recommendation reported for a page the owner never saw or accepted.

The tool call never ends: the turn hangs because the pane's wait does not resolve on send, close, abort or unload.

## Sensitive paths

- `core/**`: the round's schema, its validation and the answer builder are the contract in ADR 0001 that the `interview` skill and the pi adapter depend on.
- `hooks/register.tsx`: the tool's registration, its description the model reads, and the wait on the pane.

## Paths to skip

- `core/vendor/**`: vendored third-party code, refreshed as a whole.
- `package-lock.json`: generated.

## Nits

At most 3 nits per review, reported in one summary line.
