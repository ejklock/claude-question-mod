import { atom, read, update } from 'claude-code'
import type { ClientKeyEvent, Hook, HookFailure, On, UiOpenResult } from 'claude-code'

import { MOST_OPEN, addQuestions, answerTyped, dismiss, keptQueue, parsePending, parseQueue, pendingSchema, pendingText, pick, queueSchema, queuedText, recordAnswer, restoreQuestion, unrecordAnswer, withoutQuestions } from '../core/queue'
import type { Answered, ParsedPending, ParsedQueue, Picked, QueuedQuestion } from '../core/queue'
import type { PendingQueue } from '../types'
import { ACCENT, NO_SPINE, OPTION_ROW_GAP, focusHint, optionRow, shortcutLine } from './look'
import { waitingRound } from './pane'
import { wrappedRows } from './scrollbar'

type Host = Parameters<Hook<'ui.render'>>[0]

const TOOL = 'mcp__question-round__queue'
const PENDING_TOOL = 'mcp__question-round__pending'

// The command that opens the pending pane, named in the status line.
const PENDING_COMMAND = 'pending'
const OPENED = 'the pending pane is open'
const OPENED_UNPLACED = 'the pending pane will show once a terminal is attached'
const ALREADY_SHOWN = 'the pending pane is already open'
const NO_PENDING_QUESTIONS = 'no questions are pending'
const ROUND_IS_OPEN = 'a question round is open; the pending questions wait for its end'
// The name `next.origin` carries on a write the engine raises.
const ENGINE = 'engine'

/** The id of the pane that lists the open questions, apart from the pane of an `ask` round. */
export const PENDING_PANE_ID = 'question-pending'

const PANE_TITLE = 'Pending questions'
// Body columns the pane asks for; the engine docks it at most 45% of the terminal's columns.
const PANE_COLUMNS = 80
// Rows the drawing puts around the questions: the focus line, the header, and the blank row between the header, the questions and the shortcut line.
const FOCUS_LINE_ROWS = 1
const HEADER_ROWS = 1
const BLOCK_GAP_ROWS = 1
const SHORTCUT_ROWS = 1
// The blank row between a question's title and its first option, and between one option and the next.
const TITLE_GAP_ROWS = 1
const OPTION_GAP_ROWS = 1
// The blank row between a question's last option and its Dismiss row, and the Dismiss row itself.
const DISMISS_GAP_ROWS = 1
const DISMISS_ROWS = 1
// The one row of the text field a question without options draws where the others draw their options.
const INPUT_ROWS = 1
// The blank rows between one question and the next: one more than between options, so the options of a question read as a group.
const QUESTION_GAP_ROWS = OPTION_GAP_ROWS + 1

/** What the tool is registered with: its name, what the model reads, and the schema its input is checked against. */
export const queueTool = {
  name: 'queue',
  description: [
    'Queue questions for the owner without waiting: the call returns at once with their ids and your turn goes on.',
    'Input: { questions: [{ id: string, title: string, options?: [{ id: string, label: string }], recommended?: string }] } with at least 1 question.',
    `Ids are stable, non-empty strings: a question id is unique among the open questions and within the call, and at most ${MOST_OPEN} questions are open at once. A question id that was answered can be used again.`,
    '`options` is optional. With options, a question has 2 to 6 of them and `recommended` is the id of one: the pane preselects it and says it is recommended; without options the owner types the answer in a text field, and `recommended` is refused.',
    'The questions are listed in a pending pane beside the chat, where the owner answers them in any order.',
    'Each option the owner picks reaches you as a message of its own, one JSON line: {"pending_answer":{"id":"<question id>","choice":"<option id>"}}.',
    'The text the owner types for a question without options reaches you the same way, as {"pending_answer":{"id":"<question id>","text":"<typed text>"}}.',
    'The owner may also dismiss a question without answering it; that reaches you the same way, as {"pending_answer":{"id":"<question id>","dismissed":true}}.',
    'Result: JSON text {"queued":["<question id>", …]} in call order.',
    'You can call `pending` to reread the open questions and the answers given.',
    'An invalid call returns an error naming the field, such as `questions[0].options`.',
  ].join(' '),
  inputSchema: { ...queueSchema },
} as const

/** What the pending tool is registered with: its name, what the model reads, and the schema its input is checked against. */
export const pendingTool = {
  name: 'pending',
  description: [
    'Reread the questions you queued and the answers that reached you, and withdraw questions that no longer matter.',
    'Input: { withdraw?: string[] }, the ids of open questions to take out of the pane; with no withdraw, or an empty one, nothing is withdrawn.',
    'Result: JSON text {"open":[…],"answered":[…]}. `open` holds the open questions as you queued them, in queue order.',
    '`answered` holds the answers that reached you, in the order given and the 100 most recent: {"id":"<question id>","choice":"<option id>"} for a pick, {"id":"<question id>","text":"<typed text>"} for a typed answer, {"id":"<question id>","dismissed":true} for a dismissal.',
    'Call it after a compaction to reread what is still open and what was answered.',
    'Every id in `withdraw` must be open: an id that is not is refused naming it, and nothing is withdrawn.',
    'A withdrawn question leaves the pane without a message to you and is not in `answered`; the result is the text after the withdrawal.',
  ].join(' '),
  inputSchema: { ...pendingSchema },
} as const

/** The queue of questions the model asked and the owner has not answered; empty while none is open. */
const pendingQueue = atom({ plugin: 'question-round', key: 'queue' } as const, { questions: [] }, { shape: 'queue-1' })

/** The options a question offers: none for one the owner answers by typing. */
const optionsOf = (question: QueuedQuestion) => question.options ?? []

/** Rows the body of a question takes under its title: its options with a blank row between them, or the one row of its text field. */
const answerRows = (question: QueuedQuestion) => (question.options === undefined ? INPUT_ROWS : question.options.length + (question.options.length - 1) * OPTION_GAP_ROWS)

/** Rows a question takes: its title wrapped at the pane's columns, a blank row, its options or its text field, a blank row and the Dismiss row. */
const questionRows = (question: QueuedQuestion) => Math.max(1, wrappedRows(question.title, PANE_COLUMNS)) + TITLE_GAP_ROWS + answerRows(question) + DISMISS_GAP_ROWS + DISMISS_ROWS

/** Rows the pane asks for: the focus line, the header, every question, a blank row between questions, and the shortcut line. */
const paneRows = (questions: readonly QueuedQuestion[]) =>
  FOCUS_LINE_ROWS + HEADER_ROWS + 2 * BLOCK_GAP_ROWS + questions.reduce((rows, question) => rows + questionRows(question), 0) + Math.max(0, questions.length - 1) * QUESTION_GAP_ROWS + SHORTCUT_ROWS

const openArgs = (questions: readonly QueuedQuestion[]) => ({ id: PENDING_PANE_ID, title: PANE_TITLE, rows: paneRows(questions), columns: PANE_COLUMNS }) as const

/**
 * Reads the queue from the store through the rules the tools hold it to, since the transcript that keeps it can be edited.
 *
 * @param {Host} $ - The hook's engine handle.
 * @returns {Promise<PendingQueue>} The queue, with whatever breaks those rules left out.
 */
async function readQueue($: Host): Promise<PendingQueue> {
  return keptQueue(await read($, pendingQueue))
}

// Whether this module pinned the count of open questions as the status line; a reload of the plugin forgets it, so a write that takes the last question out clears the line without it.
let isCountShown = false

/** Clears the status line of the count of open questions. */
function clearCount($: Host): void {
  isCountShown = false
  $.ui.status(undefined)
}

/**
 * Pins the count of open questions as the status line, or clears the line when none is open and the count is pinned, or the questions were open just before. While an `ask` round is held the round owns the line, so the count is left unwritten and the round's end writes it.
 *
 * A write that takes the last question out clears the line whatever this module recorded, since a reload of the plugin forgets the record while the engine may keep the line.
 *
 * A failure to read the round is told to the owner, never thrown, so it cannot fail the write of the queue that came first.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {number} count - How many questions are open.
 * @param {boolean} wereOpen - Whether questions were open before the write that led here.
 * @returns {Promise<void>} Settles once the line is written, or left to the round.
 */
async function showCount($: Host, count: number, wereOpen = false): Promise<void> {
  try {
    if ((await waitingRound($)) !== undefined) return
    if (count === 0) {
      if (isCountShown || wereOpen) clearCount($)

      return
    }
    isCountShown = true
    $.ui.status(`${count} pending question${count === 1 ? '' : 's'} · /${PENDING_COMMAND}`)
  } catch (error) {
    await $.ui.toast(messageOf(error))
  }
}

/**
 * Writes the queue and keeps it with the conversation, so a resumed conversation brings it back; a write that changes how many questions are open writes the status line too.
 *
 * The last write decides whether the value comes back, and the line follows the count, so every write of the queue goes through here.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {(value: PendingQueue) => PendingQueue} change - Builds the queue to store from the one stored.
 * @returns {Promise<PendingQueue>} The queue stored.
 */
async function writeQueue($: Host, change: (value: PendingQueue) => PendingQueue): Promise<PendingQueue> {
  let before = 0
  const stored = await update(
    $,
    pendingQueue,
    value => {
      const kept = keptQueue(value)
      before = kept.questions.length

      return change(kept)
    },
    { lasts: 'transcript' },
  )
  if (stored.questions.length !== before) await showCount($, stored.questions.length, before > 0)

  return stored
}

// A plugin tool's result must be text, a list or nothing: the engine refuses an object (seen live in 2.1.335).
const outcome = (text: string) => ({ result: text, content: [{ type: 'text', text }] }) as const

/** The failure in its own words: what was thrown, else how the hook ran out of time. */
const failureText = (error: HookFailure) => error.message ?? `${error.kind} after ${error.budget} ms`

/** What a key does in the pending pane. */
export type QueueAction = 'previous-option' | 'next-option' | 'accept'

const KEY_ACTIONS: ReadonlyMap<string, QueueAction> = new Map([
  ['up', 'previous-option'],
  ['down', 'next-option'],
  ['return', 'accept'],
])

/** The keys the pending pane takes, as `ui.key` names them. */
export const QUEUE_KEYS: readonly string[] = [...KEY_ACTIONS.keys()]

/**
 * The action a key press stands for in the pending pane, with no modifier held.
 *
 * @param {ClientKeyEvent} event - The key as `ui.key` carries it, with the modifiers held.
 * @returns {QueueAction | undefined} The action, or undefined for a key the pane leaves alone or one pressed with a modifier.
 */
export function queueKeyAction(event: ClientKeyEvent): QueueAction | undefined {
  return event.ctrl === true || event.meta === true || event.shift === true ? undefined : KEY_ACTIONS.get(event.key)
}

const optionCount = (questions: readonly QueuedQuestion[]) => questions.reduce((count, question) => count + optionsOf(question).length, 0)

/** The cursor position of the start option of the question at `index`, the last question when `index` is past it: the recommended option, else the first. A question without options has none, so its position is where the next question's first option stands. */
function startOf(questions: readonly QueuedQuestion[], index: number): number {
  const at = Math.min(index, questions.length - 1)
  const asked = questions[at]
  if (asked === undefined) return 0
  const before = optionCount(questions.slice(0, at))

  return before + Math.max(0, optionsOf(asked).findIndex(option => option.id === asked.recommended))
}

/** The cursor read inside the options: a queue stored without one reads as the start of the first question, and one past either end as the nearest option. */
function positionOf(questions: readonly QueuedQuestion[], cursor: number | undefined): number {
  if (cursor === undefined) return startOf(questions, 0)

  return Math.min(Math.max(0, optionCount(questions) - 1), Math.max(0, cursor))
}

/** The question and the option within it that the cursor stands on. */
function locate(questions: readonly QueuedQuestion[], cursor: number | undefined): { question: number; option: number } | undefined {
  let rest = positionOf(questions, cursor)
  for (const [question, asked] of questions.entries()) {
    const count = optionsOf(asked).length
    if (rest < count) return { question, option: rest }
    rest -= count
  }

  return undefined
}

/**
 * Moves the cursor one option across all the open questions' options in order, from a question's last option to the next question's first and back, and stops at both ends.
 *
 * @param {readonly QueuedQuestion[]} questions - The open questions.
 * @param {number | undefined} cursor - The stored cursor, which a queue stored before it lacks.
 * @param {'previous' | 'next'} direction - Which way to move.
 * @returns {number} The cursor's position among all the options.
 */
export function moveCursor(questions: readonly QueuedQuestion[], cursor: number | undefined, direction: 'previous' | 'next'): number {
  const position = positionOf(questions, cursor)

  return direction === 'next' ? Math.min(Math.max(0, optionCount(questions) - 1), position + 1) : Math.max(0, position - 1)
}

/**
 * The option the cursor stands on.
 *
 * @param {readonly QueuedQuestion[]} questions - The open questions.
 * @param {number | undefined} cursor - The stored cursor, read inside the options.
 * @returns {{ id: string; choice: string } | undefined} The question's id and the option's id, or undefined when no question is open.
 */
export function underCursor(questions: readonly QueuedQuestion[], cursor: number | undefined): { id: string; choice: string } | undefined {
  const at = locate(questions, cursor)
  const asked = at === undefined ? undefined : questions[at.question]
  const option = at === undefined || asked === undefined ? undefined : optionsOf(asked)[at.option]

  return asked === undefined || option === undefined ? undefined : { id: asked.id, choice: option.id }
}

/**
 * Where the cursor rests once a question has left the queue.
 *
 * After the question under the cursor, it rests on the recommended option, else the first, of the question now at that place, the last question when none is. After another question, it stays on the option it was on, whose position shifts when an earlier question leaves.
 *
 * @param {readonly QueuedQuestion[]} questions - The open questions before the pick.
 * @param {number | undefined} cursor - The stored cursor before the pick.
 * @param {string} id - The id of the question picked on.
 * @returns {number} The cursor's position among the options that remain.
 */
export function cursorAfterPick(questions: readonly QueuedQuestion[], cursor: number | undefined, id: string): number {
  const kept = positionOf(questions, cursor)
  const at = locate(questions, cursor)
  const picked = questions.findIndex(asked => asked.id === id)
  if (at === undefined || picked < 0) return kept
  if (picked === at.question) return startOf(questions.filter(asked => asked.id !== id), at.question)

  const gone = questions[picked]

  return picked < at.question ? kept - (gone === undefined ? 0 : optionsOf(gone).length) : kept
}

/**
 * Where the cursor rests once questions have left the queue without an answer: each one withdrawn in queue order moves it as a pick of that question would.
 *
 * @param {readonly QueuedQuestion[]} questions - The open questions before the withdrawal.
 * @param {number | undefined} cursor - The stored cursor before the withdrawal.
 * @param {ReadonlySet<string>} ids - The ids of the questions withdrawn.
 * @returns {number | undefined} The cursor's position among the options that remain, or the stored cursor when nothing is withdrawn.
 */
function cursorAfterWithdraw(questions: readonly QueuedQuestion[], cursor: number | undefined, ids: ReadonlySet<string>): number | undefined {
  let rest = questions
  let at = cursor
  for (const asked of questions) {
    if (!ids.has(asked.id)) continue
    at = cursorAfterPick(rest, at, asked.id)
    rest = rest.filter(each => each.id !== asked.id)
  }

  return at
}

/** Adds the questions to the open ones in one step, so a second call sees the first one's questions. */
async function enqueue($: Host, input: unknown): Promise<{ parsed: ParsedQueue; open: QueuedQuestion[] }> {
  let parsed: ParsedQueue | undefined
  const { questions } = await writeQueue($, state => {
    parsed = parseQueue(input, state.questions)

    return parsed.isValid ? { ...state, questions: addQuestions(state.questions, parsed.questions) } : state
  })
  if (parsed === undefined) throw new Error('the queue was not updated')

  return { parsed, open: questions }
}

/** Takes the open questions the call names out of the queue in one step, with no push and no answer recorded; a call that names one that is not open changes nothing. */
async function withdraw($: Host, input: unknown): Promise<{ parsed: ParsedPending; queue: PendingQueue }> {
  let parsed: ParsedPending | undefined
  const queue = await writeQueue($, state => {
    parsed = parsePending(input, state.questions)
    if (!parsed.isValid || parsed.withdraw.length === 0) return state
    const ids = new Set(parsed.withdraw)
    const gone = state.questions.filter(question => ids.has(question.id))

    return queueOf(state, { questions: withoutQuestions(state.questions, gone), cursor: cursorAfterWithdraw(state.questions, state.cursor, ids) })
  })
  if (parsed === undefined) throw new Error('the queue was not updated')

  return { parsed, queue }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Pushes the text into the running turn and says why it did not enter, if it did not: the engine's drop reason, or the rejection's message. */
const refusalOf = ($: Host, text: string): Promise<string | undefined> => $.prompt.submit({ text, wait: false }).then(result => result.drop, messageOf)

/**
 * The stored queue for the open questions and the cursor, keeping the record of answers of the queue it replaces unless the change brings a new one.
 *
 * A queue with no open question stores no cursor, so the next question queued starts it at its initial position.
 *
 * @param {PendingQueue} state - The stored queue being replaced.
 * @param {{ questions: QueuedQuestion[]; cursor: number | undefined; answered?: Answered[] }} next - The open questions, the cursor, and the record when the change alters it.
 * @returns {PendingQueue} The queue to store.
 */
function queueOf(state: PendingQueue, next: { questions: QueuedQuestion[]; cursor: number | undefined; answered?: Answered[] }): PendingQueue {
  const answered = next.answered ?? state.answered

  return {
    questions: next.questions,
    ...(next.questions.length === 0 || next.cursor === undefined ? {} : { cursor: next.cursor }),
    ...(answered === undefined ? {} : { answered }),
  }
}

/** Puts the question of an answer, typed answer or dismissal that did not reach the model back in its place with the cursor from before the pick or dismissal, tells the owner why, and draws the pane again. */
async function giveBack($: Host, answered: Picked, reason: string, cursor: number | undefined): Promise<void> {
  const { questions } = await writeQueue($, state => queueOf(state, { questions: restoreQuestion(state.questions, answered.question, answered.index), cursor, answered: unrecordAnswer(state.answered ?? [], answered.given) }))
  await $.ui.toast(`your response to ${answered.question.id} did not reach the model (${reason}); the question is back in the pane`)
  await openPane($, questions)
}

/**
 * Takes a question out of the queue the owner has settled, pushes what it says to the model, and closes the pane once nothing is left.
 *
 * The push is not awaited: the text enters the running turn at its next step. When it does not enter, the question goes back and the owner is told.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {string} id - The id of the question settled.
 * @param {(open: readonly QueuedQuestion[]) => Picked | undefined} take - Builds what the settling changes in the open questions: a pick, a typed answer or a dismissal.
 * @returns {Promise<void>} Settles once the queue is written and, when empty, the pane is closed.
 */
async function settle($: Host, id: string, take: (open: readonly QueuedQuestion[]) => Picked | undefined): Promise<void> {
  let picked: Picked | undefined
  let before: number | undefined
  const { questions } = await writeQueue($, state => {
    picked = take(state.questions)
    before = state.cursor

    return picked === undefined
      ? state
      : queueOf(state, { questions: picked.open, cursor: cursorAfterPick(state.questions, state.cursor, id), answered: recordAnswer(state.answered ?? [], picked.given) })
  })
  if (picked === undefined) return
  const answered = picked
  refusalOf($, answered.text)
    .then(reason => (reason === undefined ? undefined : giveBack($, answered, reason, before)))
    .catch(error => $.ui.toast(messageOf(error)))
  if (questions.length === 0) await closePane($)
}

/** Answers a question the owner picked an option for. */
const answer = ($: Host, id: string, choice: string): Promise<void> => settle($, id, open => pick(open, id, choice))

/** Answers a question without options with the text the owner typed and submitted. */
const typedAnswer = ($: Host, id: string, text: string): Promise<void> => settle($, id, open => answerTyped(open, id, text))

/** Dismisses a question the owner took out without an answer. */
const dismissal = ($: Host, id: string): Promise<void> => settle($, id, open => dismiss(open, id))

/** The key of the text field of a question without options. */
export const answerKey = (id: string): string => `answer-${id}`

/** The element the focus ring last moved onto in the pending pane, by its key; none while the ring is on nothing of the plugin's. It is the pane's own memory of the engine's ring, not state of the conversation. */
let focused: string | undefined

/**
 * Whether an element is the text field of a question, by its key alone.
 *
 * @param {string | undefined} element - The key of the element holding the ring, if any.
 * @returns {boolean} True for a field's key, false for a button's or for none.
 */
export const isAnswerKey = (element: string | undefined): boolean => element?.startsWith(answerKey('')) === true

/**
 * Opens the pending pane for the open questions. A pane that was not standing starts with its ring on nothing, so the recorded element is cleared then.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {readonly QueuedQuestion[]} questions - The open questions the pane lists.
 * @returns {Promise<UiOpenResult>} What the engine answered to the open.
 */
async function placePane($: Host, questions: readonly QueuedQuestion[]): Promise<UiOpenResult> {
  if (!(await $.ui.panes()).some(each => each.id === PENDING_PANE_ID)) focused = undefined

  return $.ui.open(openArgs(questions))
}

/**
 * Opens the pending pane for the open questions, unless an `ask` round is held: the round's end opens it again.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {readonly QueuedQuestion[]} questions - The open questions the pane lists.
 * @returns {Promise<UiOpenResult | undefined>} What the engine answered to the open, or undefined at once while a round is held.
 */
async function openPane($: Host, questions: readonly QueuedQuestion[]): Promise<UiOpenResult | undefined> {
  if ((await waitingRound($)) !== undefined) return undefined

  return placePane($, questions)
}

/**
 * Closes the pending pane, whose ring goes with it, so the recorded element is cleared.
 *
 * @param {Host} $ - The hook's engine handle.
 * @returns {Promise<void>} Settles once the pane is closed.
 */
async function closePane($: Host): Promise<void> {
  focused = undefined
  await $.ui.close({ id: PENDING_PANE_ID })
}

/**
 * Whether the focused element is the text field of a question that is open now and has no options, which then takes the arrows and Enter itself.
 *
 * A field whose question is gone counts as nothing focused, so a record the ring left behind never swallows the keys of the list.
 *
 * @param {string | undefined} element - The key of the element holding the ring, if any.
 * @param {readonly QueuedQuestion[]} questions - The open questions.
 * @returns {boolean} True when the pane should pass up, down and Enter on to the engine.
 */
export function fieldHasKeys(element: string | undefined, questions: readonly QueuedQuestion[]): boolean {
  return element !== undefined && questions.some(question => question.options === undefined && answerKey(question.id) === element)
}

/**
 * Does what a key stands for: the arrows move the cursor, Enter picks the option under it.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {QueueAction} action - What the key stands for.
 * @returns {Promise<void>} Settles once the cursor is written or the pick is answered.
 */
async function keyed($: Host, action: QueueAction): Promise<void> {
  if (action === 'accept') {
    const { questions, cursor } = await readQueue($)
    const target = underCursor(questions, cursor)
    if (target !== undefined) await answer($, target.id, target.choice)

    return
  }
  const direction = action === 'next-option' ? 'next' : 'previous'
  await writeQueue($, state => (state.questions.length === 0 ? state : queueOf(state, { questions: state.questions, cursor: moveCursor(state.questions, state.cursor, direction) })))
}

/**
 * Draws the open questions as one list in the style of the `ask` pane.
 *
 * The focus hint comes first while the pane lacks the keyboard; then the header, and each question with its title and its options a blank row apart, a blank row more between questions. A question without options draws one text field in place of them, which sends the typed text when submitted and is no stop of the cursor. The accent spine marks the option under the cursor, `●` the recommended option and `○` the others, with the word `recommended` after the recommended label. A blank row and a Dismiss button, lined up under the option labels, close each question; the cursor never rests on it. A shortcut line closes the list. The buttons of the question under the cursor carry the digits and its Dismiss button carries `d`, so a key acts on that question and never on another; a click on any button acts the same way.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Parameters<Hook<'ui.render'>>[1]} e - The render event of the pane, its props saying whether the pane has the keyboard.
 * @param {PendingQueue} queue - The stored queue.
 * @returns The tree to draw in the pane.
 */
function drawQueue($: Host, e: Parameters<Hook<'ui.render'>>[1], queue: PendingQueue) {
  const elements = $.ui.resolve(e)
  const { Box, Button, Input, Text } = elements
  const { questions } = queue
  const at = locate(questions, queue.cursor)
  const underCursorQuestion = at === undefined ? undefined : questions[at.question]
  const shortcuts: ReadonlyArray<readonly [string, string]> =
    underCursorQuestion === undefined
      ? [['Enter', 'send']]
      : [['↑↓', 'move'], [`1-${optionsOf(underCursorQuestion).length}`, 'pick'], ['Enter', 'pick'], ['d', 'dismiss']]

  return (
    <Box flexDirection="column">
      {e.component !== 'Pane' || e.props.isFocused ? undefined : focusHint(Text)}
      <Box flexDirection="column" gap={BLOCK_GAP_ROWS}>
        <Box>
          <Text bold color={ACCENT}>
            Pending
          </Text>
          <Text> · </Text>
          <Text>{`${questions.length} open`}</Text>
        </Box>
        <Box flexDirection="column" gap={QUESTION_GAP_ROWS}>
          {questions.map((question, index) => (
            <Box key={`question-${question.id}`} flexDirection="column">
              <Text bold wrap="wrap">
                {question.title}
              </Text>
              <Box flexDirection="column" gap={OPTION_GAP_ROWS} marginTop={TITLE_GAP_ROWS}>
                {question.options === undefined ? (
                  <Box gap={OPTION_ROW_GAP}>
                    <Text>{NO_SPINE}</Text>
                    <Input key={answerKey(question.id)} placeholder="Type your answer" submitLabel="send" onSubmit={text => typedAnswer($, question.id, text)} />
                  </Box>
                ) : (
                  question.options.map((option, place) =>
                    optionRow(elements, {
                      rowKey: `option-row-${place}`,
                      buttonKey: `pick-${index}-${place}`,
                      label: `${option.id === question.recommended ? '●' : '○'} ${option.label}`,
                      isUnderCursor: index === at?.question && place === at.option,
                      isRecommended: option.id === question.recommended,
                      ...(index === at?.question ? { hotkey: String(place + 1) } : {}),
                      onPress: () => answer($, question.id, option.id),
                    }),
                  )
                )}
              </Box>
              <Box gap={OPTION_ROW_GAP} marginTop={DISMISS_GAP_ROWS}>
                <Text>{NO_SPINE}</Text>
                <Button key={`dismiss-${index}`} variant="secondary" {...(index === at?.question ? { hotkey: 'd' } : {})} label="Dismiss" onPress={() => dismissal($, question.id)} />
              </Box>
            </Box>
          ))}
        </Box>
        {shortcutLine(Text, shortcuts)}
      </Box>
    </Box>
  )
}

/**
 * Serves one call of the queue tool: adds its questions, opens the pane where a terminal draws it, and takes the questions out again when the pane cannot open.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {unknown} input - The call's input: `{ questions }` as the model sent it.
 * @returns A denial naming the field that broke the contract, or the ids queued.
 */
async function runQueue($: Host, input: unknown) {
  const { parsed, open } = await enqueue($, input)
  if (!parsed.isValid) return { deny: `invalid queue: ${parsed.field} ${parsed.message}` }
  try {
    if ((await $.session.surfaces()).includes('terminal')) await openPane($, open)
  } catch (error) {
    await writeQueue($, state => queueOf(state, { questions: withoutQuestions(state.questions, parsed.questions), cursor: state.cursor }))
    throw error
  }

  return outcome(queuedText(parsed.questions))
}

/**
 * Serves one call of the pending tool: withdraws the questions it names, closes the pane once none is left, and returns the open questions and the answers given.
 *
 * A pane that fails to close does not deny the call, since the withdrawal was applied: the owner is told and the text comes back.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {unknown} input - The call's input: `{ withdraw }` when the model sent one.
 * @returns A denial naming the field that broke the contract, or the text after the withdrawal.
 */
async function runPending($: Host, input: unknown) {
  const { parsed, queue } = await withdraw($, input)
  if (!parsed.isValid) return { deny: `invalid pending: ${parsed.field} ${parsed.message}` }
  if (parsed.withdraw.length > 0 && queue.questions.length === 0) await closePane($).catch(error => $.ui.toast(messageOf(error)))

  return outcome(pendingText(queue.questions, queue.answered ?? []))
}

/**
 * Closes the pending pane when one stands, for an `ask` round that is about to open its own pane. The questions stay queued, and the round's end opens the pane again.
 *
 * The round owns the status line meanwhile, so the count of open questions is cleared when any is open; the round's end writes it again. A pane that fails to close is told to the owner, never thrown, so it cannot fail the round.
 *
 * @param {Host} $ - The hook's engine handle.
 * @returns {Promise<void>} Settles once the pane is closed, or the failure is told.
 */
export async function closePaneForRound($: Host): Promise<void> {
  try {
    if ((await $.ui.panes()).some(each => each.id === PENDING_PANE_ID)) await closePane($)
  } catch (error) {
    await $.ui.toast(messageOf(error))
  }
  try {
    if ((await readQueue($)).questions.length > 0) clearCount($)
  } catch (error) {
    await $.ui.toast(messageOf(error))
  }
}

/**
 * Closes the pending pane when one stands, for a conversation that starts without the queue: a `/clear` ends the session with the reason `clear` and fires no `session.start`.
 *
 * A pane that fails to close is told to the owner, never thrown, so it cannot hold up the end of the session.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {string} reason - Why the session ended.
 * @returns {Promise<void>} Settles once the pane is closed, or the reason leaves it open.
 */
async function closePaneAfter($: Host, reason: string): Promise<void> {
  if (reason !== 'clear') return
  clearCount($)
  try {
    if ((await $.ui.panes()).some(each => each.id === PENDING_PANE_ID)) await closePane($)
  } catch (error) {
    await $.ui.toast(messageOf(error))
  }
}

/**
 * Brings the pending pane in step with the stored queue: opens it, unfocused and without waiting, for open questions on a terminal when it is not there, and closes it when no question is open. The status line follows the count, so one left from an earlier conversation is cleared when none is open.
 *
 * It runs on every `session.start`, which carries no sign of a resume, so it may close a pane left standing with nothing to list; the hook on the kept queue's own write runs it too, which covers a queue that comes back after the session started. The pane outlasts a conversation that starts empty, so it can stand with nothing to list; a kept queue that comes back needs it drawn again. A pane already there draws from the stored queue and is left as it is; while an `ask` round is held the pane is not opened, and the round's end runs this again. A failure is told to the owner, never thrown, so it cannot hold up the session.
 *
 * @param {Host} $ - The hook's engine handle.
 * @returns {Promise<void>} Settles once the pane is in step with the queue.
 */
export async function restorePane($: Host): Promise<void> {
  try {
    const { questions } = await readQueue($)
    await showCount($, questions.length)
    const isStanding = (await $.ui.panes()).some(each => each.id === PENDING_PANE_ID)
    if (questions.length === 0) {
      if (isStanding) await closePane($)

      return
    }
    if (!isStanding && (await $.session.surfaces()).includes('terminal')) await openPane($, questions)
  } catch (error) {
    await $.ui.toast(messageOf(error))
  }
}

/**
 * Opens the pending pane for the owner who typed its command: the engine draws a pane the person asked for at any width.
 *
 * Nothing is opened while an `ask` round is held, which has the pane's place until it ends, or when no question is open, or when the pane is already drawn.
 *
 * @param {Host} $ - The hook's engine handle.
 * @returns {Promise<string>} What the command says.
 */
export async function openPendingPane($: Host): Promise<string> {
  if ((await waitingRound($)) !== undefined) return ROUND_IS_OPEN
  const { questions } = await readQueue($)
  if (questions.length === 0) return NO_PENDING_QUESTIONS
  if ((await $.ui.panes()).some(each => each.id === PENDING_PANE_ID && each.isPlaced)) return ALREADY_SHOWN

  return (await placePane($, questions)).isPlaced ? OPENED : OPENED_UNPLACED
}

/** Records the element the pane's focus ring moved onto, once the move has landed. */
const recordFocus: Hook<'ui.focus'> = async (_$, e, next) => {
  const result = await next(e)
  if (result.deny === undefined) focused = e.element

  return result
}

/** Leaves a key to the text field that holds the ring, else does what the key stands for in the list. */
const takeKey: Hook<'ui.key'> = async ($, e, next) => {
  const action = queueKeyAction(e)
  if (action === undefined) return next(e)
  if (isAnswerKey(focused) && fieldHasKeys(focused, (await readQueue($)).questions)) return next(e)
  // The key waits for this hook at most 50 ms, so the write goes on after the key is taken.
  keyed($, action).catch(error => $.ui.toast(messageOf(error)))

  return {}
}

/**
 * Serves the queue and pending tools and draws the pending pane from the stored questions.
 *
 * @param {On} on - The hook registrar of the mod.
 */
export function registerQueue(on: On): void {
  on('ui.render', { component: 'Pane', requestId: PENDING_PANE_ID }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const stored = await readQueue($)
    if (stored.questions.length === 0) return next(e)

    return drawQueue($, e, stored)
  })

  on('ui.focus', { component: 'Pane', requestId: PENDING_PANE_ID }, recordFocus)

  on('ui.key', { component: 'Pane', requestId: PENDING_PANE_ID, key: QUEUE_KEYS }, takeKey)

  on('session.end', async ($, e, next) => {
    await closePaneAfter($, e.reason)

    return next(e)
  })

  // The engine raises the write of a kept queue that comes back on a resume: before `session.start` when a process starts, after `session.end` when it happens inside one. Whichever of this hook and the `session.start` hook first sees the terminal opens the pane, and the standing check in `restorePane` stops the second. The write of the mod itself needs no reopening. A failure to open is only toasted, and the write stands.
  on('state.set', { plugin: 'question-round', key: 'queue' }, async ($, e, next) => {
    const result = await next(e)
    if (next.origin.plugin === ENGINE) await restorePane($)

    return result
  })

  on('tool.run', { tool: TOOL }, ($, e) => runQueue($, { questions: 'questions' in e ? e.questions : undefined })).catch((_, __, next) => ({ deny: `the queue failed: ${failureText(next.error)}` }))

  on('tool.run', { tool: PENDING_TOOL }, ($, e) => runPending($, 'withdraw' in e ? { withdraw: e.withdraw } : {})).catch((_, __, next) => ({ deny: `the pending call failed: ${failureText(next.error)}` }))
}
