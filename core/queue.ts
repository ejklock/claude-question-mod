import { Type, Check, Errors } from './vendor/typebox.mjs'
import type { Static } from './vendor/typebox.mjs'
import { questionSchema, questionViolation, schemaViolation } from './round'
import type { Question, Violation } from './round'

/** The most questions the queue holds open at once. */
export const MOST_OPEN = 20

const ROOT = 'queue'

/** The JSON Schema of a call that queues questions, which the model reads and the validation checks. Cross-field rules live in `parseQueue`. */
export const queueSchema = Type.Object({
  questions: Type.Array(questionSchema, { minItems: 1 }),
})

/** The questions one call queues, in order. */
export type QueueCall = Static<typeof queueSchema>

/** The questions to add, or the path of the first field that broke the contract and why. */
export type ParsedQueue = { isValid: true; questions: Question[] } | ({ isValid: false } & Violation)

/** What one pick or dismissal changes: the questions still open, the text to push to the model, and the question taken out with its place in the queue. */
export type Picked = { open: Question[]; text: string; question: Question; index: number }

/** The first id a queued question repeats, among the ids already open and the ones the call queued before it. */
function repeatedId(open: readonly Question[], questions: readonly Question[]): Violation | undefined {
  const taken = new Set(open.map(question => question.id))
  for (const [index, question] of questions.entries()) {
    if (taken.has(question.id)) return { field: `questions[${index}].id`, message: `is already used by a question that is open or earlier in this call: ${question.id}` }
    taken.add(question.id)
  }

  return undefined
}

/** The first question of the call that breaks a rule of its own. */
function brokenQuestion(questions: readonly Question[]): Violation | undefined {
  for (const [index, question] of questions.entries()) {
    const violation = questionViolation(question, `questions[${index}]`)
    if (violation !== undefined) return violation
  }

  return undefined
}

/**
 * Parses the queue tool's input into the questions to add to the open ones.
 *
 * @param {unknown} input - The tool call's input as the model sent it.
 * @param {readonly Question[]} open - The questions still waiting for an answer.
 * @returns {ParsedQueue} The questions, or the field path and message of the first violation.
 */
export function parseQueue(input: unknown, open: readonly Question[]): ParsedQueue {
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
 * @param {readonly Question[]} open - The questions still waiting for an answer.
 * @param {readonly Question[]} added - The questions the call queued.
 * @returns {Question[]} The open questions in order, the added ones last.
 */
export function addQuestions(open: readonly Question[], added: readonly Question[]): Question[] {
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
 * @param {readonly Question[]} open - The questions still waiting for an answer.
 * @param {string} id - The id of the question picked on.
 * @param {string} choice - The id of the option picked.
 * @returns {Picked | undefined} The questions still open and the text, or undefined when the question is not open or has no such option.
 */
export function pick(open: readonly Question[], id: string, choice: string): Picked | undefined {
  const index = open.findIndex(question => question.id === id)
  const asked = open[index]
  if (asked === undefined || !asked.options.some(option => option.id === choice)) return undefined

  return { open: open.filter(question => question.id !== id), text: answerText(id, choice), question: asked, index }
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
 * @param {readonly Question[]} open - The questions still waiting for an answer.
 * @param {string} id - The id of the question dismissed.
 * @returns {Picked | undefined} The questions still open and the text, or undefined when the question is not open.
 */
export function dismiss(open: readonly Question[], id: string): Picked | undefined {
  const index = open.findIndex(question => question.id === id)
  const asked = open[index]
  if (asked === undefined) return undefined

  return { open: open.filter(question => question.id !== id), text: dismissalText(id), question: asked, index }
}

/**
 * Puts a question back where it stood, after an answer that did not reach the model; a question whose id is open again stays as it is.
 *
 * @param {readonly Question[]} open - The questions still waiting for an answer.
 * @param {Question} question - The question that was taken out.
 * @param {number} index - The place it held among the open questions, as `pick` or `dismiss` reported it.
 * @returns {Question[]} The open questions with the question back at its place, or at the end when fewer are open now.
 */
export function restoreQuestion(open: readonly Question[], question: Question, index: number): Question[] {
  if (open.some(each => each.id === question.id)) return [...open]

  return [...open.slice(0, index), question, ...open.slice(index)]
}

/**
 * Takes the questions a call added out of the open ones again, when the call failed after storing them.
 *
 * @param {readonly Question[]} open - The questions still waiting for an answer.
 * @param {readonly Question[]} added - The questions the failed call had queued.
 * @returns {Question[]} The open questions without the added ones.
 */
export function withoutQuestions(open: readonly Question[], added: readonly Question[]): Question[] {
  const ids = new Set(added.map(question => question.id))

  return open.filter(question => !ids.has(question.id))
}

/**
 * What the tool returns: the ids it queued, in call order.
 *
 * @param {readonly Question[]} questions - The questions the call queued.
 * @returns {string} The JSON text.
 */
export function queuedText(questions: readonly Question[]): string {
  return JSON.stringify({ queued: questions.map(question => question.id) })
}
