import type { Hook, Register } from 'claude-code'

import { acceptedAnswers, givenAnswers, parseRound, resultText, roundSchema } from '../core/round'
import type { Round, RoundResult } from '../core/round'
import type { PendingRound } from '../types'
import { PANE_ID, announceReady, claimRound, clearReady, openRound, registerPane, takeRound } from './pane'

type Host = Parameters<Hook<'ui.render'>>[0]

const TOOL = 'mcp__question-round__ask'
const READY = 'question round ready: /question'
const UNAVAILABLE = 'the question pane is unavailable here; ask in prose instead'
const ALREADY_OPEN = 'a question round is already open; wait for its answer before asking another'
const NONE_WAITING = 'no question round is waiting'
const DEFAULT_TITLE = 'Questions'
// Rows for the page title, the heading, the six options a question can hold, the buttons and the hint.
const PAGE_ROWS = 12

// What the engine puts beside a tool's own arguments.
const RESERVED: ReadonlySet<string> = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta'])

const DESCRIPTION = [
  'Ask the owner a whole round of decisions at once in a pane, and get one answer per question.',
  'Input: { title?: string, questions: [{ id: string, title: string, options: [{ id: string, label: string }], recommended?: string }] } with at least 1 question.',
  'Ids are stable, non-empty strings: question ids are unique in the round, option ids unique within their question.',
  'Each question has 2 to 6 options. `recommended` is the id of one of its options: the pane preselects and stars it, and Enter accepts it. A question without `recommended` starts with nothing chosen and must be answered before the owner can send.',
  'The owner pages through the questions, chooses an option on each and sends from a summary page.',
  'Result: JSON text { "cancelled": boolean, "answers": [{ "id": questionId, "choice": optionId }] } with the answers in question order.',
  '`cancelled` is true when the owner closed the pane before sending; `answers` then holds only the questions the owner answered.',
  'An invalid round returns an error naming the field, such as `questions[0].options`. When the pane is unavailable the call returns an error: ask in prose instead.',
  'One round can be open at a time.',
].join(' ')

/** Rows the pane asks for: the taller of a page and the summary. */
const paneRows = (round: Round) => Math.max(PAGE_ROWS, round.questions.length + 5)

const openArgs = (round: Round) => ({
  id: PANE_ID,
  title: round.title ?? DEFAULT_TITLE,
  focus: true,
  closeOnEscape: true,
  rows: paneRows(round),
}) as const

const outcome = (result: RoundResult) => ({
  result,
  content: [{ type: 'text', text: resultText(result) }],
}) as const

/** What the owner gave once the pane is gone: the round sent from the summary, or what was answered before it closed. */
function resultOf(round: Round, held: PendingRound | undefined): RoundResult {
  if (held === undefined) return { cancelled: true, answers: [] }
  const accepted = acceptedAnswers(round, held.given)
  if (held.isSending === true && accepted.isComplete) return { cancelled: false, answers: accepted.answers }

  return { cancelled: true, answers: givenAnswers(round, held.given) }
}

/** Opens the round's pane, tells the owner where a pane that waits undrawn is, and waits for it to close; false where no pane can be shown. */
async function showAndWait($: Host, round: Round): Promise<boolean> {
  const closing = $.ui.open({ ...openArgs(round), wait: true }).then(
    closed => ({ closed }),
    (error: unknown) => ({ error }),
  )
  const panes = await $.ui.panes()
  if (panes.some(pane => pane.id === PANE_ID && !pane.isPlaced)) announceReady($, READY)
  const settled = await closing

  return !('error' in settled) && settled.closed.isPlaced
}

export const register: Register = on => {
  registerPane(on)

  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: 'ask', description: DESCRIPTION, inputSchema: { ...roundSchema }, isDeferred: false })
    await $.command.register({ name: 'question', description: 'Open the question round the model is waiting on' })

    return next(e)
  })

  on('command.run', { command: 'question' }, async $ => {
    const current = await openRound($)
    if (current === undefined) return { text: NONE_WAITING }
    const opened = await $.ui.open(openArgs(current.round))
    if (opened.isPlaced) await clearReady($)

    return { text: opened.isPlaced ? 'question round opened' : `question round not shown: ${opened.reason}` }
  })

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const callId = e.tool_use_id
    const parsed = parseRound(Object.fromEntries(Object.entries(e).filter(([name]) => !RESERVED.has(name))))
    if (!parsed.isValid) return { deny: `invalid round: ${parsed.field} ${parsed.message}` }
    if (!(await $.session.surfaces()).includes('terminal')) return { deny: UNAVAILABLE }
    if (!(await claimRound($, callId, parsed.round))) return { deny: ALREADY_OPEN }
    let held: PendingRound | undefined
    let isShown = false
    try {
      isShown = await showAndWait($, parsed.round)
    } finally {
      held = await takeRound($, callId)
      await clearReady($)
    }

    return isShown ? outcome(resultOf(parsed.round, held)) : { deny: UNAVAILABLE }
  }).catch(() => ({ deny: UNAVAILABLE }))
}
