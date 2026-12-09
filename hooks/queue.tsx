import { atom, read, update } from 'claude-code'
import type { Hook, HookFailure, On } from 'claude-code'

import { MOST_OPEN, addQuestions, parseQueue, pick, queueSchema, queuedText, restoreQuestion, withoutQuestions } from '../core/queue'
import type { ParsedQueue, Picked } from '../core/queue'
import type { Question } from '../core/round'

type Host = Parameters<Hook<'ui.render'>>[0]

const TOOL = 'mcp__question-round__queue'

/** The id of the pane that lists the open questions, apart from the pane of an `ask` round. */
export const PENDING_PANE_ID = 'question-pending'

const PANE_TITLE = 'Pending questions'
// Body columns the pane asks for; the engine docks it at most 45% of the terminal's columns.
const PANE_COLUMNS = 80
// The rows of a question's title, and the blank row between one question and the next.
const TITLE_ROWS = 1
const QUESTION_GAP_ROWS = 1

/** The accent spine drawn before the preselected option, and the blank of the same width before the others. */
const SPINE = '▌'
const NO_SPINE = ' '
const ACCENT = 'suggestion'

/** What the tool is registered with: its name, what the model reads, and the schema its input is checked against. */
export const queueTool = {
  name: 'queue',
  description: [
    'Queue questions for the owner without waiting: the call returns at once with their ids and your turn goes on.',
    'Input: { questions: [{ id: string, title: string, options: [{ id: string, label: string }], recommended?: string }] } with at least 1 question.',
    `Ids are stable, non-empty strings: a question id is unique among the open questions and within the call, and at most ${MOST_OPEN} questions are open at once. A question id that was answered can be used again.`,
    'Each question has 2 to 6 options. `recommended` is the id of one of its options: the pane preselects it and says it is recommended.',
    'The questions are listed in a pending pane beside the chat, where the owner answers them in any order.',
    'Each option the owner picks reaches you as a message of its own, one JSON line: {"pending_answer":{"id":"<question id>","choice":"<option id>"}}.',
    'Result: JSON text {"queued":["<question id>", …]} in call order.',
    'An invalid call returns an error naming the field, such as `questions[0].options`.',
  ].join(' '),
  inputSchema: { ...queueSchema },
} as const

/** The queue of questions the model asked and the owner has not answered; empty while none is open. */
const pendingQueue = atom({ plugin: 'question-round', key: 'queue' } as const, { questions: [] }, { shape: 'queue-1' })

/** Rows the pane asks for: every question's title and options, with a blank row between questions. */
const paneRows = (questions: readonly Question[]) =>
  questions.reduce((rows, question) => rows + TITLE_ROWS + question.options.length, 0) + Math.max(0, questions.length - 1) * QUESTION_GAP_ROWS

const openArgs = (questions: readonly Question[]) => ({ id: PENDING_PANE_ID, title: PANE_TITLE, rows: paneRows(questions), columns: PANE_COLUMNS }) as const

// A plugin tool's result must be text, a list or nothing: the engine refuses an object (seen live in 2.1.335).
const outcome = (text: string) => ({ result: text, content: [{ type: 'text', text }] }) as const

/** The failure in its own words: what was thrown, else how the hook ran out of time. */
const failureText = (error: HookFailure) => error.message ?? `${error.kind} after ${error.budget} ms`

/** Adds the questions to the open ones in one step, so a second call sees the first one's questions. */
async function enqueue($: Host, input: unknown): Promise<{ parsed: ParsedQueue; open: Question[] }> {
  let parsed: ParsedQueue | undefined
  const { questions } = await update($, pendingQueue, state => {
    parsed = parseQueue(input, state.questions)

    return parsed.isValid ? { questions: addQuestions(state.questions, parsed.questions) } : state
  })
  if (parsed === undefined) throw new Error('the queue was not updated')

  return { parsed, open: questions }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Pushes the text into the running turn and says why it did not enter, if it did not: the engine's drop reason, or the rejection's message. */
const refusalOf = ($: Host, text: string): Promise<string | undefined> => $.prompt.submit({ text, wait: false }).then(result => result.drop, messageOf)

/** Puts the question of an answer that did not reach the model back in its place, tells the owner why, and draws the pane again. */
async function giveBack($: Host, answered: Picked, reason: string): Promise<void> {
  const { questions } = await update($, pendingQueue, state => ({ questions: restoreQuestion(state.questions, answered.question, answered.index) }))
  await $.ui.toast(`the answer to ${answered.question.id} did not reach the model (${reason}); the question is back in the pane`)
  await $.ui.open(openArgs(questions))
}

/**
 * Answers a question the owner picked an option for: it leaves the queue, its answer is pushed to the model, and the pane closes once nothing is left.
 *
 * The push is not awaited: the text enters the running turn at its next step. When it does not enter, the question goes back and the owner is told.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {string} id - The id of the question picked on.
 * @param {string} choice - The id of the option picked.
 * @returns {Promise<void>} Settles once the queue is written and, when empty, the pane is closed.
 */
async function answer($: Host, id: string, choice: string): Promise<void> {
  let picked: Picked | undefined
  const { questions } = await update($, pendingQueue, state => {
    picked = pick(state.questions, id, choice)

    return picked === undefined ? state : { questions: picked.open }
  })
  if (picked === undefined) return
  const answered = picked
  refusalOf($, answered.text)
    .then(reason => (reason === undefined ? undefined : giveBack($, answered, reason)))
    .catch(error => $.ui.toast(messageOf(error)))
  if (questions.length === 0) await $.ui.close({ id: PENDING_PANE_ID })
}

/** One option: the accent spine and `●` when it is the preselected one, `○` otherwise, and the word `recommended` after the recommended label. */
function optionRow($: Host, elements: ReturnType<Host['ui']['resolve']>, question: Question, position: { question: number; option: number }) {
  const { Box, Button, Text } = elements
  const option = question.options[position.option]
  const isRecommended = option?.id === question.recommended

  return (
    <Box key={`option-row-${position.option}`} gap={1}>
      <Text {...(isRecommended ? { color: ACCENT } : {})}>{isRecommended ? SPINE : NO_SPINE}</Text>
      <Button
        key={`pick-${position.question}-${position.option}`}
        plain
        label={`${isRecommended ? '●' : '○'} ${option?.label ?? ''}`}
        onPress={() => answer($, question.id, option?.id ?? '')}
      />
      {isRecommended && <Text italic>recommended</Text>}
    </Box>
  )
}

/**
 * Draws the open questions in order, each with its options.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Parameters<Hook<'ui.render'>>[1]} e - The render event of the pane.
 * @param {readonly Question[]} questions - The open questions.
 * @returns The tree to draw in the pane.
 */
function drawQueue($: Host, e: Parameters<Hook<'ui.render'>>[1], questions: readonly Question[]) {
  const elements = $.ui.resolve(e)
  const { Box, Text } = elements

  return (
    <Box flexDirection="column" gap={QUESTION_GAP_ROWS}>
      {questions.map((question, index) => (
        <Box key={`question-${question.id}`} flexDirection="column">
          <Text bold wrap="wrap">
            {question.title}
          </Text>
          {question.options.map((_, position) => optionRow($, elements, question, { question: index, option: position }))}
        </Box>
      ))}
    </Box>
  )
}

/**
 * Serves the queue tool and draws the pending pane from the stored questions.
 *
 * @param {On} on - The hook registrar of the mod.
 */
export function registerQueue(on: On): void {
  on('ui.render', { component: 'Pane', requestId: PENDING_PANE_ID }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const { questions } = await read($, pendingQueue)
    if (questions.length === 0) return next(e)

    return drawQueue($, e, questions)
  })

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const { parsed, open } = await enqueue($, { questions: 'questions' in e ? e.questions : undefined })
    if (!parsed.isValid) return { deny: `invalid queue: ${parsed.field} ${parsed.message}` }
    try {
      if ((await $.session.surfaces()).includes('terminal')) await $.ui.open(openArgs(open))
    } catch (error) {
      await update($, pendingQueue, state => ({ questions: withoutQuestions(state.questions, parsed.questions) }))
      throw error
    }

    return outcome(queuedText(parsed.questions))
  }).catch((_, __, next) => ({ deny: `the queue failed: ${failureText(next.error)}` }))
}
