import { Type, Check, Errors } from './vendor/typebox.mjs'
import type { Static } from './vendor/typebox.mjs'
import { questionSchema, questionViolation, schemaViolation } from './round'
import type { Violation } from './round'

/** The most questions the queue holds open at once. */
export const MOST_OPEN = 20

const ROOT = 'queue'
const PENDING_ROOT = 'pending'

/** The JSON Schema of one queued question: a question of a round whose options are optional, an absent list meaning the owner types the answer. Cross-field rules live in `queuedViolation`. */
export const queuedQuestionSchema = Type.Object({
  ...questionSchema.properties,
  options: Type.Optional(questionSchema.properties.options),
})

/** One question of the queue, named by an id unique among the open ones; without `options` the owner types the answer. */
export type QueuedQuestion = Static<typeof queuedQuestionSchema>

/** The JSON Schema of a call that queues questions, which the model reads and the validation checks. Cross-field rules live in `parseQueue`. */
export const queueSchema = Type.Object({
  questions: Type.Array(queuedQuestionSchema, { minItems: 1 }),
})

/** The questions one call queues, in order. */
export type QueueCall = Static<typeof queueSchema>

/** The questions to add, or the path of the first field that broke the contract and why. */
export type ParsedQueue = { isValid: true; questions: QueuedQuestion[] } | ({ isValid: false } & Violation)

/** What one pick, typed answer or dismissal changes: the questions still open, the text to push to the model, the question taken out with its place in the queue, and the answer to record once it reaches the model. */
export type Picked = { open: QueuedQuestion[]; text: string; question: QueuedQuestion; index: number; given: Answered }

/** The first id a queued question repeats, among the ids already open and the ones the call queued before it. */
function repeatedId(open: readonly QueuedQuestion[], questions: readonly QueuedQuestion[]): Violation | undefined {
  const taken = new Set(open.map(question => question.id))
  for (const [index, question] of questions.entries()) {
    if (taken.has(question.id)) return { field: `questions[${index}].id`, message: `is already used by a question that is open or earlier in this call: ${question.id}` }
    taken.add(question.id)
  }

  return undefined
}

/**
 * The first rule a queued question breaks that its schema cannot express: the rules of a question of a round when it has options, and for one without them a control character in the context and a recommendation, which would name an option it lacks.
 *
 * @param {QueuedQuestion} question - The question to check.
 * @param {string} at - The question's path in the input, such as `questions[0]`.
 * @returns {Violation | undefined} The field path and message of the first violation, or undefined when the question holds.
 */
export function queuedViolation(question: QueuedQuestion, at: string): Violation | undefined {
  if (question.options !== undefined) return questionViolation({ ...question, options: question.options }, at)
  const { recommended, ...typedQuestion } = question
  const violation = questionViolation({ ...typedQuestion, options: [] }, at)
  if (violation !== undefined) return violation

  return recommended === undefined ? undefined : { field: `${at}.recommended`, message: 'needs options to name one; a question without options takes a typed answer' }
}

/** The first question of the call that breaks a rule of its own. */
function brokenQuestion(questions: readonly QueuedQuestion[]): Violation | undefined {
  for (const [index, question] of questions.entries()) {
    const violation = queuedViolation(question, `questions[${index}]`)
    if (violation !== undefined) return violation
  }

  return undefined
}

/**
 * Parses the queue tool's input into the questions to add to the open ones.
 *
 * @param {unknown} input - The tool call's input as the model sent it.
 * @param {readonly QueuedQuestion[]} open - The questions still waiting for an answer.
 * @returns {ParsedQueue} The questions, or the field path and message of the first violation.
 */
export function parseQueue(input: unknown, open: readonly QueuedQuestion[]): ParsedQueue {
  if (!Check(queueSchema, input)) {
    const violation = schemaViolation(Errors(queueSchema, input), ROOT)

    return { isValid: false, field: violation?.field ?? ROOT, message: violation?.message ?? 'is not a queue call' }
  }
  const violation = brokenQuestion(input.questions) ?? repeatedId(open, input.questions)
  if (violation !== undefined) return { isValid: false, ...violation }
  if (open.length + input.questions.length > MOST_OPEN) {
    return { isValid: false, field: 'questions', message: `would leave more than ${MOST_OPEN} questions open` }
  }

  return { isValid: true, questions: input.questions }
}

/**
 * The open questions with the ones just queued after them.
 *
 * @param {readonly QueuedQuestion[]} open - The questions still waiting for an answer.
 * @param {readonly QueuedQuestion[]} added - The questions the call queued.
 * @returns {QueuedQuestion[]} The open questions in order, the added ones last.
 */
export function addQuestions(open: readonly QueuedQuestion[], added: readonly QueuedQuestion[]): QueuedQuestion[] {
  return [...open, ...added]
}

/**
 * The text the model reads when an option is picked: one JSON line naming the question and the option.
 *
 * @param {string} id - The question's id.
 * @param {string} choice - The picked option's id.
 * @returns {string} The JSON text.
 */
export function answerText(id: string, choice: string): string {
  return JSON.stringify({ pending_answer: { id, choice } })
}

/**
 * Answers a question: it leaves the open ones and its answer is the text to push.
 *
 * @param {readonly QueuedQuestion[]} open - The questions still waiting for an answer.
 * @param {string} id - The id of the question picked on.
 * @param {string} choice - The id of the option picked.
 * @returns {Picked | undefined} The questions still open and the text, or undefined when the question is not open or has no such option.
 */
export function pick(open: readonly QueuedQuestion[], id: string, choice: string): Picked | undefined {
  const index = open.findIndex(question => question.id === id)
  const asked = open[index]
  if (asked === undefined || asked.options?.some(option => option.id === choice) !== true) return undefined

  return { open: open.filter(question => question.id !== id), text: answerText(id, choice), question: asked, index, given: { id, choice } }
}

/**
 * The text the model reads when the owner types the answer to a question: one JSON line naming the question and the text as typed.
 *
 * @param {string} id - The question's id.
 * @param {string} text - The text the owner typed, untrimmed.
 * @returns {string} The JSON text.
 */
export function typedText(id: string, text: string): string {
  return JSON.stringify({ pending_answer: { id, text } })
}

/**
 * Answers a question without options with the text the owner typed: it leaves the open ones and its answer is the text to push.
 *
 * @param {readonly QueuedQuestion[]} open - The questions still waiting for an answer.
 * @param {string} id - The id of the question answered.
 * @param {string} text - The text the owner typed, which is pushed as typed.
 * @returns {Picked | undefined} The questions still open and the text, or undefined when the question is not open, has options, or the text is empty after trimming.
 */
export function answerTyped(open: readonly QueuedQuestion[], id: string, text: string): Picked | undefined {
  const index = open.findIndex(question => question.id === id)
  const asked = open[index]
  if (asked === undefined || asked.options !== undefined || text.trim() === '') return undefined

  return { open: open.filter(question => question.id !== id), text: typedText(id, text), question: asked, index, given: { id, text } }
}

/**
 * The text the model reads when the owner dismisses a question: one JSON line naming it.
 *
 * @param {string} id - The question's id.
 * @returns {string} The JSON text.
 */
export function dismissalText(id: string): string {
  return JSON.stringify({ pending_answer: { id, dismissed: true } })
}

/**
 * Dismisses a question: it leaves the open ones without an answer and the dismissal is the text to push.
 *
 * @param {readonly QueuedQuestion[]} open - The questions still waiting for an answer.
 * @param {string} id - The id of the question dismissed.
 * @returns {Picked | undefined} The questions still open and the text, or undefined when the question is not open.
 */
export function dismiss(open: readonly QueuedQuestion[], id: string): Picked | undefined {
  const index = open.findIndex(question => question.id === id)
  const asked = open[index]
  if (asked === undefined) return undefined

  return { open: open.filter(question => question.id !== id), text: dismissalText(id), question: asked, index, given: { id, dismissed: true } }
}

/**
 * Puts a question back where it stood, after an answer that did not reach the model; a question whose id is open again stays as it is.
 *
 * @param {readonly QueuedQuestion[]} open - The questions still waiting for an answer.
 * @param {QueuedQuestion} question - The question that was taken out.
 * @param {number} index - The place it held among the open questions, as `pick`, `answerTyped` or `dismiss` reported it.
 * @returns {QueuedQuestion[]} The open questions with the question back at its place, or at the end when fewer are open now.
 */
export function restoreQuestion(open: readonly QueuedQuestion[], question: QueuedQuestion, index: number): QueuedQuestion[] {
  if (open.some(each => each.id === question.id)) return [...open]

  return [...open.slice(0, index), question, ...open.slice(index)]
}

/**
 * Takes the questions a call added out of the open ones again, when the call failed after storing them.
 *
 * @param {readonly QueuedQuestion[]} open - The questions still waiting for an answer.
 * @param {readonly QueuedQuestion[]} added - The questions the failed call had queued.
 * @returns {QueuedQuestion[]} The open questions without the added ones.
 */
export function withoutQuestions(open: readonly QueuedQuestion[], added: readonly QueuedQuestion[]): QueuedQuestion[] {
  const ids = new Set(added.map(question => question.id))

  return open.filter(question => !ids.has(question.id))
}

/**
 * What the tool returns: the ids it queued, in call order.
 *
 * @param {readonly QueuedQuestion[]} questions - The questions the call queued.
 * @returns {string} The JSON text.
 */
export function queuedText(questions: readonly QueuedQuestion[]): string {
  return JSON.stringify({ queued: questions.map(question => question.id) })
}

/** The JSON Schema of a call that rereads the queue and may withdraw questions from it. */
export const pendingSchema = Type.Object({
  withdraw: Type.Optional(Type.Array(Type.String())),
})

/** An answer that reached the model: the option picked, the text typed, or the dismissal. */
export type Answered = { id: string; choice: string } | { id: string; text: string } | { id: string; dismissed: true }

/** The most answers the queue keeps for `pending` to return: the most recent ones. */
export const MOST_ANSWERED = 100

/** The ids of the questions to withdraw, or the path of the first field that broke the contract and why. */
export type ParsedPending = { isValid: true; withdraw: string[] } | ({ isValid: false } & Violation)

/**
 * Parses the pending tool's input into the ids of the open questions to withdraw.
 *
 * @param {unknown} input - The tool call's input as the model sent it.
 * @param {readonly QueuedQuestion[]} open - The questions still waiting for an answer.
 * @returns {ParsedPending} The ids to withdraw (none when `withdraw` is absent or empty), or the field path and message of the first violation: a field of the wrong type, or the first id that is not open.
 */
export function parsePending(input: unknown, open: readonly QueuedQuestion[]): ParsedPending {
  if (!Check(pendingSchema, input)) {
    const violation = schemaViolation(Errors(pendingSchema, input), PENDING_ROOT)

    return { isValid: false, field: violation?.field ?? PENDING_ROOT, message: violation?.message ?? 'is not a pending call' }
  }
  const withdraw = input.withdraw ?? []
  const openIds = new Set(open.map(question => question.id))
  const missing = withdraw.findIndex(id => !openIds.has(id))
  if (missing >= 0) return { isValid: false, field: `withdraw[${missing}]`, message: `is not an open question: ${withdraw[missing]}` }

  return { isValid: true, withdraw }
}

/** Whether two entries of the record are the same answer: the same question and the same pick, the same text, or both a dismissal. */
function sameAnswer(left: Answered, right: Answered): boolean {
  if (left.id !== right.id) return false
  if ('choice' in left) return 'choice' in right && left.choice === right.choice
  if ('text' in left) return 'text' in right && left.text === right.text

  return 'dismissed' in right
}

/**
 * Adds an answer that reached the model to the record, keeping the most recent ones.
 *
 * @param {readonly Answered[]} answered - The answers recorded so far, oldest first.
 * @param {Answered} given - The answer to record.
 * @returns {Answered[]} The record with the answer last, at most `MOST_ANSWERED` long.
 */
export function recordAnswer(answered: readonly Answered[], given: Answered): Answered[] {
  return [...answered, given].slice(-MOST_ANSWERED)
}

/**
 * Takes an answer that did not reach the model out of the record again: the latest entry that is the same answer, the same question with the same pick, the same text or the same dismissal.
 *
 * @param {readonly Answered[]} answered - The answers recorded so far, oldest first.
 * @param {Answered} given - The answer to take out.
 * @returns {Answered[]} The record without that entry.
 */
export function unrecordAnswer(answered: readonly Answered[], given: Answered): Answered[] {
  const index = answered.findLastIndex(each => sameAnswer(each, given))

  return index < 0 ? [...answered] : [...answered.slice(0, index), ...answered.slice(index + 1)]
}

/**
 * What the pending tool returns: the open questions as queued and the answers given, in the order given.
 *
 * @param {readonly QueuedQuestion[]} open - The questions still waiting for an answer.
 * @param {readonly Answered[]} answered - The answers that reached the model.
 * @returns {string} The JSON text.
 */
export function pendingText(open: readonly QueuedQuestion[], answered: readonly Answered[]): string {
  return JSON.stringify({ open, answered })
}

const answeredSchema = Type.Union([
  Type.Object({ id: Type.String({ minLength: 1 }), choice: Type.String({ minLength: 1 }) }),
  Type.Object({ id: Type.String({ minLength: 1 }), text: Type.String({ minLength: 1 }) }),
  Type.Object({ id: Type.String({ minLength: 1 }), dismissed: Type.Literal(true) }),
])

/** The queue as stored: the open questions, the answers that reached the model, and the cursor. */
export type KeptQueue = { questions: QueuedQuestion[]; answered?: Answered[]; cursor?: number }

/** The questions of a stored list that hold the rules of a queued question, each id once and at most `MOST_OPEN`, in the order stored. */
function keptQuestions(stored: unknown): QueuedQuestion[] {
  if (!Array.isArray(stored)) return []
  const ids = new Set<string>()
  const open: QueuedQuestion[] = []
  for (const each of stored) {
    if (!Check(queuedQuestionSchema, each) || queuedViolation(each, 'question') !== undefined || ids.has(each.id)) continue
    ids.add(each.id)
    open.push(each)
    if (open.length === MOST_OPEN) break
  }

  return open
}

/**
 * The queue a stored value stands for.
 *
 * The transcript that keeps the queue can be edited, so a stored value is read through the rules the tools hold the queue to rather than trusted: a question that breaks them is dropped, a repeated id keeps the first, the open questions and the record are capped, an answer of neither shape is dropped, and a cursor that is not a non-negative integer is left out.
 *
 * @param {unknown} value - What the store holds.
 * @returns {KeptQueue} The queue; the empty one when the value is not an object.
 */
export function keptQueue(value: unknown): KeptQueue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { questions: [] }
  const stored: unknown = Reflect.get(value, 'answered')
  const cursor: unknown = Reflect.get(value, 'cursor')
  const answered = Array.isArray(stored) ? stored.filter((each): each is Answered => Check(answeredSchema, each)).slice(-MOST_ANSWERED) : undefined

  return {
    questions: keptQuestions(Reflect.get(value, 'questions')),
    ...(answered === undefined ? {} : { answered }),
    ...(typeof cursor === 'number' && Number.isInteger(cursor) && cursor >= 0 ? { cursor } : {}),
  }
}
