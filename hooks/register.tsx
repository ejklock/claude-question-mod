import type { Hook, HookFailure, Register } from 'claude-code'

import { acceptedAnswers, givenAnswers, parseRound, resultText, roundSchema } from '../core/round'
import type { Round, RoundResult } from '../core/round'
import type { PendingRound } from '../types'
import { PANE_ID, claimRound, registerPane, takeRound, waitingRound } from './pane'
import { closePaneForRound, openPendingPane, pendingTool, queueTool, registerQueue, restorePane } from './queue'
import { pageRows, summaryRows } from './scrollbar'

type Host = Parameters<Hook<'ui.render'>>[0]

const TOOL = 'mcp__question-round__ask'
const UNAVAILABLE = 'the question pane is unavailable here; ask in prose instead'
const ALREADY_OPEN = 'a question round is already open; wait for its answer before asking another'
const DEFAULT_TITLE = 'Questions'
const QUESTION_COMMAND = 'question'
const COMMAND_DESCRIPTION = 'Open the pane of the question round that waits for your answer'
const PENDING_COMMAND = 'pending'
const PENDING_COMMAND_DESCRIPTION = 'Open the pane that lists the questions waiting for your answer'
const WAITING_STATUS = `A question round is waiting: type /${QUESTION_COMMAND} to answer it`
const NO_ROUND_WAITING = 'no question round is waiting to be answered'
const ALREADY_SHOWN = 'the question pane is already open'
const OPENED = 'the question pane is open'
// How long a round that waits for its pane to be placed lets pass between two looks at it.
const PLACEMENT_POLL_MS = 250

// What the engine puts beside a tool's own arguments.
const RESERVED: ReadonlySet<string> = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta'])

const DESCRIPTION = [
  'Ask the owner a whole round of decisions at once in a pane; one answer per question comes back.',
  'Input: { title?: string, questions: [{ id: string, title: string, context?: string, options: [{ id: string, label: string, description?: string }], recommended?: string }] } with at least 1 question.',
  'Ids are stable non-empty strings, unique among questions, and among options per question.',
  'Each question has 2 to 6 options. `recommended` names one by id: the pane preselects it and says so, and Enter accepts it. Without it nothing starts chosen and sending needs an answer.',
  '`context` is Markdown drawn under the title; `description` is plain text under its label: an example of what it gives, and its cost. Neither holds a control character but tab and newline.',
  'The owner pages through the questions, chooses on each and sends from a summary. A narrow terminal leaves the pane undrawn and the call waiting until the owner types /question, which opens the pane at any width.',
  'Result: JSON text { "cancelled": boolean, "answers": [{ "id": questionId, "choice": optionId }] } with the answers in question order.',
  '`cancelled` is true when the owner closes the pane early; `answers` then holds those answered.',
  'An invalid round returns an error naming the field, such as `questions[0].options`; with no pane it errors: ask in prose instead.',
  'One round can be open at a time.',
].join(' ')

/** Rows the pane asks for: the taller of the tallest page and the summary, each with the focus line and the warning line it may carry. */
const paneRows = (round: Round) => Math.max(...round.questions.map(question => pageRows(question)), summaryRows(round))

// Body columns the pane asks for. The engine docks the pane at most 45% of the terminal's columns, so the request needs no measure of the terminal.
const PANE_COLUMNS = 120

const openArgs = (round: Round) => ({
  id: PANE_ID,
  title: round.title ?? DEFAULT_TITLE,
  focus: true,
  closeOnEscape: true,
  rows: paneRows(round),
  columns: PANE_COLUMNS,
}) as const

// A plugin tool's result must be text, a list or nothing: the engine refuses an object (seen live in 2.1.335).
const outcome = (result: RoundResult) => {
  const text = resultText(result)

  return { result: text, content: [{ type: 'text', text }] } as const
}

/** What the owner gave once the pane is gone: the round sent from the summary, or what was answered before it closed. */
function resultOf(round: Round, held: PendingRound | undefined): RoundResult {
  if (held === undefined) return { cancelled: true, answers: [] }
  const accepted = acceptedAnswers(round, held.given)
  if (held.isSending === true && accepted.isComplete) return { cancelled: false, answers: accepted.answers }

  return { cancelled: true, answers: givenAnswers(round, held.given) }
}

/**
 * Waits until the pane the round opened is drawn, showing a status line that names the command which draws it.
 *
 * Below the width an unasked pane is drawn at, the pane stays open undrawn until the owner opens it with the command. The wait ends with the turn: a refused sleep closes the pane.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {AbortSignal} signal - The signal of the hook's dispatch, which ends the wait when the turn aborts.
 * @returns {Promise<boolean>} True once the pane is drawn; false when it is gone or the turn ended the wait.
 */
async function untilPlaced($: Host, signal: AbortSignal): Promise<boolean> {
  $.ui.status(WAITING_STATUS)
  try {
    for (;;) {
      const pane = (await $.ui.panes()).find(each => each.id === PANE_ID)
      if (pane === undefined) return false
      if (pane.isPlaced) return true
      const isSlept = await $.clock.sleep(PLACEMENT_POLL_MS, { signal }).then(
        () => true,
        () => false,
      )
      if (!isSlept) {
        await $.ui.close({ id: PANE_ID })

        return false
      }
    }
  } finally {
    $.ui.status(undefined)
  }
}

/**
 * Opens the round's pane and waits for it to close.
 *
 * The first open does not wait: a pane the owner did not ask for is left undrawn below the engine's width, and the open answers at once. The wait comes once the pane is drawn.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Round} round - The round to show.
 * @param {AbortSignal} signal - The signal of the hook's dispatch.
 * @returns {Promise<void>} Settles once the pane has closed, or the wait for it ended.
 */
async function waitOnPane($: Host, round: Round, signal: AbortSignal): Promise<void> {
  let opened = await $.ui.open(openArgs(round))
  for (;;) {
    if (!opened.isPlaced && !(await untilPlaced($, signal))) return
    opened = await $.ui.open({ ...openArgs(round), wait: true })
    if (opened.isPlaced) return
  }
}

/**
 * Takes the round back and opens the pending pane again for the questions still queued.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {string} callId - The tool call that held the round.
 * @returns {Promise<PendingRound | undefined>} The round as it stood when it was taken.
 */
async function endRound($: Host, callId: string): Promise<PendingRound | undefined> {
  try {
    return await takeRound($, callId)
  } finally {
    await restorePane($)
  }
}

/**
 * Collects the owner's answers in the pane, closing the pending pane meanwhile, and releases the claim and reopens the pending pane on every exit.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {string} callId - The tool call that holds the round.
 * @param {Round} round - The round to ask.
 * @param {AbortSignal} signal - The signal of the hook's dispatch.
 * @returns {Promise<RoundResult>} What the owner gave.
 */
async function collect($: Host, callId: string, round: Round, signal: AbortSignal): Promise<RoundResult> {
  let held: PendingRound | undefined
  try {
    await closePaneForRound($)
    await waitOnPane($, round, signal)
  } finally {
    held = await endRound($, callId)
  }

  return resultOf(round, held)
}

/**
 * Opens the pane of the round that waits, at any width: the owner typed the command, so the engine draws it.
 *
 * @param {Host} $ - The hook's engine handle.
 * @returns {Promise<string>} What the command says.
 */
async function openWaitingPane($: Host): Promise<string> {
  const waiting = await waitingRound($)
  if (waiting === undefined) return NO_ROUND_WAITING
  if ((await $.ui.panes()).some(pane => pane.id === PANE_ID && pane.isPlaced)) return ALREADY_SHOWN
  await $.ui.open(openArgs(waiting.round))

  return OPENED
}

/** The failure in its own words: what was thrown, else how the hook ran out of time. */
const failureText = (error: HookFailure) => error.message ?? `${error.kind} after ${error.budget} ms`

export const register: Register = on => {
  registerPane(on)
  registerQueue(on)

  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: 'ask', description: DESCRIPTION, inputSchema: { ...roundSchema }, isDeferred: false })
    await $.tool.register({ ...queueTool, isDeferred: false })
    await $.tool.register({ ...pendingTool, isDeferred: false })
    await $.command.register({ name: QUESTION_COMMAND, description: COMMAND_DESCRIPTION, immediate: true })
    await $.command.register({ name: PENDING_COMMAND, description: PENDING_COMMAND_DESCRIPTION, immediate: true })
    await restorePane($)

    return next(e)
  })

  on('command.run', { command: QUESTION_COMMAND }, async $ => ({ text: await openWaitingPane($) })).catch((_, __, next) => ({ text: `the question pane did not open: ${failureText(next.error)}` }))

  on('command.run', { command: PENDING_COMMAND }, async $ => ({ text: await openPendingPane($) })).catch((_, __, next) => ({ text: `the pending pane did not open: ${failureText(next.error)}` }))

  on('tool.run', { tool: TOOL }, async ($, e, next) => {
    const callId = e.tool_use_id
    const parsed = parseRound(Object.fromEntries(Object.entries(e).filter(([name]) => !RESERVED.has(name))))
    if (!parsed.isValid) return { deny: `invalid round: ${parsed.field} ${parsed.message}` }
    if (!(await $.session.surfaces()).includes('terminal')) return { deny: UNAVAILABLE }
    if (!(await claimRound($, callId, parsed.round))) return { deny: ALREADY_OPEN }

    return outcome(await collect($, callId, parsed.round, next.signal))
  }).catch((_, __, next) => ({ deny: `the question round failed: ${failureText(next.error)}` }))
}
