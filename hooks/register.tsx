import type { Hook, HookFailure, Register } from 'claude-code'

import { acceptedAnswers, givenAnswers, parseRound, resultText, roundSchema } from '../core/round'
import type { Option, Question, Round, RoundResult } from '../core/round'
import type { PendingRound } from '../types'
import { askRound, registerDialog } from './dialog'
import { PANE_ID, claimRound, registerPane, takeRound } from './pane'
import { queueTool, registerQueue } from './queue'

type Host = Parameters<Hook<'ui.render'>>[0]

const TOOL = 'mcp__question-round__ask'
const UNAVAILABLE = 'the question pane is unavailable here; ask in prose instead'
const ALREADY_OPEN = 'a question round is already open; wait for its answer before asking another'
const DEFAULT_TITLE = 'Questions'
// Rows an option takes, and the blank row between one option and the next.
const OPTION_ROWS = 1
const OPTION_GAP_ROWS = 1
// Rows the drawing puts around the content of a page and of the summary, each as the drawing places it.
const FOCUS_LINE_ROWS = 1
const HEADER_ROWS = 2
const HEADER_GAP_ROWS = 1
const PLACE_ROWS = 1
const TITLE_ROWS = 1
// The blank row between the question title and the first option of a page.
const TITLE_GAP_ROWS = 1
// The blank row between the question title and its context.
const CONTEXT_GAP_ROWS = 1
// Columns a context and a description are assumed to wrap at. The pane's width is unknown when it opens and the engine docks it at most 45% of the terminal, so this is that share of the narrowest terminal the pane is drawn in (144 columns), less the indent of a description; asking for more rows than the text takes is harmless, since the engine caps the rows and the body scrolls.
const WRAP_COLUMNS = 60
const BUTTON_ROWS = 1
// The blank row above the buttons of a page, and the one between the buttons and the shortcut line of a page and of the summary.
const PAGE_BUTTON_GAP_ROWS = 2
const SUMMARY_BUTTON_GAP_ROWS = 1
const SHORTCUT_ROWS = 1
const SUMMARY_HEADING_ROWS = 1
// The blank rows between the heading, the answers with the warning under them, and the buttons of the summary.
const SUMMARY_GAP_ROWS = 2
const SEND_WARNING_ROWS = 1
const PAGE_CHROME_ROWS = FOCUS_LINE_ROWS + HEADER_ROWS + HEADER_GAP_ROWS + PLACE_ROWS + TITLE_ROWS + TITLE_GAP_ROWS + PAGE_BUTTON_GAP_ROWS + BUTTON_ROWS + SHORTCUT_ROWS
const SUMMARY_CHROME_ROWS = FOCUS_LINE_ROWS + HEADER_ROWS + HEADER_GAP_ROWS + SUMMARY_HEADING_ROWS + SUMMARY_GAP_ROWS + SEND_WARNING_ROWS + SUMMARY_BUTTON_GAP_ROWS + BUTTON_ROWS + SHORTCUT_ROWS

// What the engine puts beside a tool's own arguments.
const RESERVED: ReadonlySet<string> = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta'])

const DESCRIPTION = [
  'Ask the owner a whole round of decisions at once in a pane; one answer per question comes back.',
  'Input: { title?: string, questions: [{ id: string, title: string, context?: string, options: [{ id: string, label: string, description?: string }], recommended?: string }] } with at least 1 question.',
  'Ids are stable non-empty strings, unique among questions, and among options per question.',
  'Each question has 2 to 6 options. `recommended` names one by id: the pane preselects it and says so, and Enter accepts it. Without it nothing starts chosen and sending needs an answer.',
  '`context` is Markdown drawn under the title; `description` is plain text under its label: an example of what it gives, and its cost. Neither holds a control character but tab and newline; the dialog shows labels only.',
  'The owner pages through the questions, chooses on each and sends from a summary. A narrow terminal asks in a dialog instead: question by question, the recommended option first and starred; 2 to 10 questions that all have `recommended` first offers to accept every recommendation, or to review one by one.',
  'Result: JSON text { "cancelled": boolean, "answers": [{ "id": questionId, "choice": optionId }] } with the answers in question order.',
  '`cancelled` is true when the owner closes the pane or dialog early; `answers` then holds those answered.',
  'An invalid round returns an error naming the field, such as `questions[0].options`; with no pane it errors: ask in prose instead.',
  'One round can be open at a time.',
].join(' ')

/** The rows a text takes wrapped at `WRAP_COLUMNS`: each of its lines at least one, none for an empty text. */
const wrappedRows = (text: string | undefined) => (text === undefined || text === '' ? 0 : text.split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / WRAP_COLUMNS)), 0))

/** Rows the page of a question takes: the chrome, the context with its blank row, and the options with the blank row between them and the wrapped rows of their descriptions. */
const pageRows = (question: Question) => {
  const context = question.context === undefined || question.context === '' ? 0 : CONTEXT_GAP_ROWS + wrappedRows(question.context)
  const descriptions = question.options.reduce((rows: number, option: Option) => rows + wrappedRows(option.description), 0)

  return question.options.length * OPTION_ROWS + (question.options.length - 1) * OPTION_GAP_ROWS + descriptions + context + PAGE_CHROME_ROWS
}

/** Rows the pane asks for: the taller of the tallest page and the summary, each with the focus line and the warning line it may carry. */
const paneRows = (round: Round) => Math.max(...round.questions.map(pageRows), round.questions.length + SUMMARY_CHROME_ROWS)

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
 * Opens the round's pane and waits for it to close, where the pane is drawn at once.
 *
 * The first open asks whether the pane is placed and does not wait: where a surface leaves it undrawn, the open answers at once and a wait would not hold.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Round} round - The round to show.
 * @returns {Promise<boolean>} True when the pane was drawn and has closed; false when it is undrawn.
 */
async function waitOnPane($: Host, round: Round): Promise<boolean> {
  const placed = await $.ui.open(openArgs(round))
  if (!placed.isPlaced) return false

  return (await $.ui.open({ ...openArgs(round), wait: true })).isPlaced
}

/**
 * Collects the owner's answers: in the pane where it is drawn, else in the engine's question dialog; releases the claim on every exit.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {string} callId - The tool call that holds the round.
 * @param {Round} round - The round to ask.
 * @returns {Promise<RoundResult>} What the owner gave.
 */
async function collect($: Host, callId: string, round: Round): Promise<RoundResult> {
  let dialog: RoundResult | undefined
  let held: PendingRound | undefined
  try {
    if (!(await waitOnPane($, round))) {
      await $.ui.close({ id: PANE_ID })
      dialog = await askRound($, round)
    }
  } finally {
    held = await takeRound($, callId)
  }

  return dialog ?? resultOf(round, held)
}

/** The failure in its own words: what was thrown, else how the hook ran out of time. */
const failureText = (error: HookFailure) => error.message ?? `${error.kind} after ${error.budget} ms`

export const register: Register = on => {
  registerPane(on)
  registerQueue(on)
  registerDialog(on)

  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: 'ask', description: DESCRIPTION, inputSchema: { ...roundSchema }, isDeferred: false })
    await $.tool.register({ ...queueTool, isDeferred: false })

    return next(e)
  })

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const callId = e.tool_use_id
    const parsed = parseRound(Object.fromEntries(Object.entries(e).filter(([name]) => !RESERVED.has(name))))
    if (!parsed.isValid) return { deny: `invalid round: ${parsed.field} ${parsed.message}` }
    if (!(await $.session.surfaces()).includes('terminal')) return { deny: UNAVAILABLE }
    if (!(await claimRound($, callId, parsed.round))) return { deny: ALREADY_OPEN }

    return outcome(await collect($, callId, parsed.round))
  }).catch((_, __, next) => ({ deny: `the question round failed: ${failureText(next.error)}` }))
}
