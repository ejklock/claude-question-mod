import { Type, Check, Errors } from './vendor/typebox.mjs'
import type { Static } from './vendor/typebox.mjs'

const MIN_OPTIONS = 2
const MAX_OPTIONS = 6

/** A control character the pane refuses in text it draws: every one but tab and newline. */
const REFUSED_CONTROL = /(?![\t\n])\p{Cc}/u

const optionSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  label: Type.String({ minLength: 1 }),
  description: Type.Optional(Type.String()),
})

/** The JSON Schema of one question, shared by every tool that asks one. Cross-field rules live in `questionViolation`. */
export const questionSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  title: Type.String({ minLength: 1 }),
  context: Type.Optional(Type.String()),
  options: Type.Array(optionSchema, { minItems: MIN_OPTIONS, maxItems: MAX_OPTIONS }),
  recommended: Type.Optional(Type.String()),
})

/** The JSON Schema of a round that the model reads and the validation checks. Cross-field rules live in `parseRound`. */
export const roundSchema = Type.Object({
  title: Type.Optional(Type.String()),
  questions: Type.Array(questionSchema, { minItems: 1 }),
})

/** One option of a question, named by an id unique within its question. */
export type Option = Static<typeof optionSchema>

/** One question of a round, named by an id unique within the round. */
export type Question = Static<typeof questionSchema>

/** The round the model asks: its title and its questions in order. */
export type Round = Static<typeof roundSchema>

/** The option the owner gave for one question. */
export type Answer = { id: string; choice: string }

/** What the tool returns: whether the owner closed the round unsent, and the answers given. */
export type RoundResult = { cancelled: boolean; answers: Answer[] }

/** A parsed round, or the path of the first field that broke the contract and why. */
export type ParsedRound = { isValid: true; round: Round } | { isValid: false; field: string; message: string }

/** What sending would return, or the ids of the questions still without an answer. */
export type AcceptedAnswers = { isComplete: true; answers: Answer[] } | { isComplete: false; unanswered: string[] }

const ROOT = 'round'

/** What breaks a contract: the path of the field and why. */
export type Violation = { field: string; message: string }

/** A field path as written in an error: `questions[0].options[1].id`; the whole input is named by `root`. */
function fieldPath(segments: readonly string[], root: string): string {
  if (segments.length === 0) return root

  return segments.reduce((path, segment) => {
    if (/^\d+$/.test(segment)) return `${path}[${segment}]`

    return path === '' ? segment : `${path}.${segment}`
  }, '')
}

/** The segments of a JSON Pointer such as `/questions/0/options`. */
function pointerSegments(pointer: string): string[] {
  return pointer === '' ? [] : pointer.slice(1).split('/').map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))
}

/** Words for the violations the model most often makes; the validator's own wording stands for the rest. */
function describeViolation(keyword: string, params: Record<string, unknown>, fallback: string): string {
  if (keyword === 'minItems') return `must have at least ${String(params['limit'])} items`
  if (keyword === 'maxItems') return `must have at most ${String(params['limit'])} items`
  if (keyword === 'required') return 'is required'

  return fallback
}

/**
 * The first violation among a schema's validation errors, as a field path and what is wrong.
 *
 * @param {ReturnType<typeof Errors>} errors - What `Errors` reported for the input against its schema.
 * @param {string} root - The name a violation of the whole input carries as its field.
 * @returns {Violation | undefined} The first violation, or undefined when there is none.
 */
export function schemaViolation(errors: ReturnType<typeof Errors>, root: string): Violation | undefined {
  const [error] = errors
  if (error === undefined) return undefined
  const segments = pointerSegments(error.instancePath)
  const missing = error.keyword === 'required' ? (error.params['requiredProperties'] as unknown) : undefined
  const missingName = Array.isArray(missing) ? String(missing[0]) : undefined
  const path = missingName === undefined ? segments : [...segments, missingName]

  return { field: fieldPath(path, root), message: describeViolation(error.keyword, error.params, error.message) }
}

/**
 * The first rule a schema cannot express that one question breaks: a control character other than tab and newline in the context or a description, unique option ids, and `recommended` naming an option.
 *
 * @param {Question} question - The question to check.
 * @param {string} at - The question's path in the input, such as `questions[0]`.
 * @returns {Violation | undefined} The field path and message of the first violation, or undefined when the question holds.
 */
export function questionViolation(question: Question, at: string): Violation | undefined {
  if (question.context !== undefined && REFUSED_CONTROL.test(question.context)) {
    return { field: `${at}.context`, message: 'holds a control character other than tab and newline' }
  }
  const optionIds = new Set<string>()
  for (const [position, option] of question.options.entries()) {
    if (option.description !== undefined && REFUSED_CONTROL.test(option.description)) {
      return { field: `${at}.options[${position}].description`, message: 'holds a control character other than tab and newline' }
    }
    if (optionIds.has(option.id)) return { field: `${at}.options[${position}].id`, message: `duplicates the id of an earlier option: ${option.id}` }
    optionIds.add(option.id)
  }
  if (question.recommended !== undefined && !optionIds.has(question.recommended)) {
    return { field: `${at}.recommended`, message: `names no option of the question: ${question.recommended}` }
  }

  return undefined
}

/** The first rule a schema cannot express that the round breaks: unique question ids, and each question's own rules. */
function crossFieldViolation(round: Round): Violation | undefined {
  const questionIds = new Set<string>()
  for (const [index, question] of round.questions.entries()) {
    const at = `questions[${index}]`
    if (questionIds.has(question.id)) return { field: `${at}.id`, message: `duplicates the id of an earlier question: ${question.id}` }
    questionIds.add(question.id)
    const violation = questionViolation(question, at)
    if (violation !== undefined) return violation
  }

  return undefined
}

/**
 * Parses the tool's input into a round.
 *
 * @param {unknown} input - The tool call's input as the model sent it.
 * @returns {ParsedRound} The round, or the field path and message of the first violation.
 */
export function parseRound(input: unknown): ParsedRound {
  if (!Check(roundSchema, input)) {
    const violation = schemaViolation(Errors(roundSchema, input), ROOT)

    return { isValid: false, field: violation?.field ?? ROOT, message: violation?.message ?? 'is not a round' }
  }
  const violation = crossFieldViolation(input)

  return violation === undefined ? { isValid: true, round: input } : { isValid: false, ...violation }
}

/**
 * The option the owner gave for a question, else its standing recommendation.
 *
 * @param {Question} question - The question asked.
 * @param {readonly Answer[]} given - The answers the owner has given so far.
 * @returns {string | undefined} The option id, or undefined when nothing is chosen or recommended.
 */
export function selectedChoice(question: Question, given: readonly Answer[]): string | undefined {
  return given.find(answer => answer.id === question.id)?.choice ?? question.recommended
}

/**
 * The answers the owner gave, in question order; a recommendation that merely stood is not one.
 *
 * @param {Round} round - The round asked.
 * @param {readonly Answer[]} given - The answers the owner has given so far.
 * @returns {Answer[]} One answer per question the owner answered, in the round's order.
 */
export function givenAnswers(round: Round, given: readonly Answer[]): Answer[] {
  return round.questions.flatMap(question => given.filter(answer => answer.id === question.id).slice(-1))
}

/**
 * What sending the round returns: each question's given choice, else its standing recommendation.
 *
 * @param {Round} round - The round asked.
 * @param {readonly Answer[]} given - The answers the owner has given so far.
 * @returns {AcceptedAnswers} The answers in question order, or the ids of the questions with neither choice nor recommendation.
 */
export function acceptedAnswers(round: Round, given: readonly Answer[]): AcceptedAnswers {
  const answers: Answer[] = []
  const unanswered: string[] = []
  for (const question of round.questions) {
    const choice = selectedChoice(question, given)
    if (choice === undefined) unanswered.push(question.id)
    else answers.push({ id: question.id, choice })
  }

  return unanswered.length === 0 ? { isComplete: true, answers } : { isComplete: false, unanswered }
}

/**
 * The result as the tool sends it: JSON text with the cancelled flag first.
 *
 * @param {RoundResult} result - Whether the round was cancelled and the answers given.
 * @returns {string} The JSON text.
 */
export function resultText(result: RoundResult): string {
  return JSON.stringify({ cancelled: result.cancelled, answers: result.answers })
}
