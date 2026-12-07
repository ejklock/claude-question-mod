import type { Hook, On } from 'claude-code'

import type { Answer, Option, Question, Round, RoundResult } from '../core/round'

type Host = Parameters<Hook<'ui.render'>>[0]

/** The most options the engine's dialog holds. */
const DIALOG_OPTIONS = 4
const HEADER_COLUMNS = 12
/** How many replies to one question may name no single option before the round ends in an error. */
const MOST_UNNAMED_REPLIES = 3
const STAR = ' ★'

/** The dialog the round is asking now: what its `ui.render` hook must tell apart from any other question. */
type Asking = {
  title: string | undefined
  question: string
  header: string
  options: readonly Option[]
  /** Set when the last answer named no option. */
  notice: string | undefined
}

/** The dialog this plugin's round is asking; undefined while it asks none, so another AskUserQuestion is left as the engine draws it. */
let asking: Asking | undefined

const label = (question: Question, option: Option) => `${option.id}) ${option.label}${option.id === question.recommended ? STAR : ''}`

/** The options the dialog holds: the recommended one first, then the others in order, up to what the dialog takes. */
function dialogOptions(question: Question): Option[] {
  const recommended = question.options.find(option => option.id === question.recommended)
  const others = question.options.filter(option => option !== recommended)

  return [...(recommended === undefined ? [] : [recommended]), ...others].slice(0, DIALOG_OPTIONS)
}

/**
 * The option a reply names: a label the dialog showed, else the one option whose id or exact label it is.
 *
 * A reply that fits several options, or none, names no option, and the code never picks among them. Spaces around the reply are ignored once the reply as typed fits none.
 *
 * @param {Question} question - The question asked.
 * @param {readonly Option[]} shown - The options the dialog showed.
 * @param {string} reply - The label chosen, or the text typed under Other.
 * @returns {Option | undefined} The option named, or undefined when the reply names none or more than one.
 */
function namedOption(question: Question, shown: readonly Option[], reply: string): Option | undefined {
  for (const text of new Set([reply, reply.trim()])) {
    const chosen = shown.find(option => label(question, option) === text)
    if (chosen !== undefined) return chosen
    const fitting = question.options.filter(option => option.id === text || option.label === text)
    if (fitting.length > 0) return fitting.length === 1 ? fitting[0] : undefined
  }

  return undefined
}

/** What one question's dialog came to: an option chosen, a dismissal, or replies that never named a single option. */
type AskedQuestion = { kind: 'chosen'; choice: string } | { kind: 'dismissed' } | { kind: 'unresolved' }

const singleLine = (text: string) => text.replace(/\s+/g, ' ')

/**
 * Asks one question in the engine's dialog until a reply names one option.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Round} round - The round being asked.
 * @param {number} index - The question's position in the round.
 * @returns {Promise<AskedQuestion>} The option chosen, a dismissal, or that replies kept naming no single option.
 */
async function askQuestion($: Host, round: Round, index: number): Promise<AskedQuestion> {
  const question = round.questions[index]
  if (question === undefined) return { kind: 'dismissed' }
  const shown = dialogOptions(question)
  const header = `${index + 1} of ${round.questions.length}`.slice(0, HEADER_COLUMNS)
  let notice: string | undefined
  for (let unnamed = 0; unnamed < MOST_UNNAMED_REPLIES; unnamed += 1) {
    asking = { title: round.title, question: question.title, header, options: question.options, notice }
    let reply: string
    try {
      reply = await $.ui.ask(question.title, { options: shown.map(option => label(question, option)), header })
    } catch {
      return { kind: 'dismissed' }
    }
    const named = namedOption(question, shown, reply)
    if (named !== undefined) return { kind: 'chosen', choice: named.id }
    notice = `"${singleLine(reply)}" named no option, or more than one: type the id of one option`
  }

  return { kind: 'unresolved' }
}

/**
 * Runs the round in the engine's own dialog, one question at a time.
 *
 * An answer exists once the owner chose or typed an option; a dismissed dialog ends the round as cancelled with the answers given before it.
 * Replies that keep naming no single option end it in an error, which is not a cancellation.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Round} round - The round to ask.
 * @returns {Promise<RoundResult>} The answers in question order, cancelled when a dialog was dismissed.
 * @throws {Error} When replies to one question kept naming no single option, naming that question and the answers given.
 */
export async function askRound($: Host, round: Round): Promise<RoundResult> {
  const answers: Answer[] = []
  try {
    for (const [index, question] of round.questions.entries()) {
      const asked = await askQuestion($, round, index)
      if (asked.kind === 'dismissed') return { cancelled: true, answers }
      if (asked.kind === 'unresolved') throw new Error(`question ${question.id} was not answered: ${MOST_UNNAMED_REPLIES} replies named no single option; answers given: ${JSON.stringify(answers)}`)
      answers.push({ id: question.id, choice: asked.choice })
    }
  } finally {
    asking = undefined
  }

  return { cancelled: false, answers }
}

/** Whether the dialog the engine draws is the one this plugin's round is asking. */
function isAsking(questions: readonly unknown[], current: Asking): boolean {
  const [first] = questions

  return (
    questions.length === 1 &&
    typeof first === 'object' &&
    first !== null &&
    'question' in first &&
    first.question === current.question &&
    'header' in first &&
    first.header === current.header
  )
}

/** What is drawn above the dialog: the round's title, every option when the dialog cannot hold them, and the line for a reply that named no option. */
function aboveRows(current: Asking): string[] {
  const listed = current.options.length > DIALOG_OPTIONS ? current.options.map(option => `${option.id}) ${option.label}`) : []

  return [...(current.title === undefined ? [] : [current.title]), ...listed, ...(current.notice === undefined ? [] : [current.notice])].map(singleLine)
}

/**
 * Draws the round's title, the options beyond the dialog's four and the notice for a reply that named no option above the dialog of this plugin's round.
 *
 * @param {On} on - The hook registrar of the mod.
 */
export function registerDialog(on: On): void {
  on('ui.render', { component: 'AskUserQuestion' }, async ($, e, next) => {
    const current = asking
    if (current === undefined || !isAsking(e.props.questions, current)) return next(e)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {aboveRows(current).map(row => (
          <Text wrap="truncate-end">{row}</Text>
        ))}
        {await next(e)}
      </Box>
    )
  })
}
