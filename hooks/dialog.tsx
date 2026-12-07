import type { Hook, On } from 'claude-code'

import type { Answer, Option, Question, Round, RoundResult } from '../core/round'

type Host = Parameters<Hook<'ui.render'>>[0]

/** The most options the engine's dialog holds. */
const DIALOG_OPTIONS = 4
const HEADER_COLUMNS = 12
/** How many replies to one question may name no single option before the round ends in an error. */
const MOST_UNNAMED_REPLIES = 3
const STAR = ' ★'
const REVIEW = 'Review one by one'
const OFFER_HEADER = 'Recommended'
/** How many columns of a reply the line above echoes. */
const ECHOED_REPLY = 24
/** The engine counts a text above a dialog as one row to the line and one more for each 40 terminal columns, and holds the tree to 12 rows. */
const ROWS_ABOVE = 12
const ROW_COLUMNS = 40
/** The offer lists one row per question, and the engine draws at most 12 rows above a dialog: the title, ten questions and a notice. */
const OFFER_LEAST_QUESTIONS = 2
const OFFER_MOST_QUESTIONS = 10

/** The dialog the round is asking now: what its `ui.render` hook must tell apart from any other question. */
type Asking = {
  title: string | undefined
  question: string
  header: string
  /** The rows drawn under the title: what the dialog cannot hold itself. */
  listed: readonly string[]
  /** Set when the last answer named no choice. */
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

/** What one dialog came to: a choice named, a dismissal, or replies that never named a single choice. */
type Outcome<T> = { kind: 'named'; value: T } | { kind: 'dismissed' } | { kind: 'unresolved' }

/** One dialog to ask: its words, what sits above it, and how a reply names a choice. */
type Prompt<T> = {
  question: string
  header: string
  labels: string[]
  listed: string[]
  /** The reply's value, or undefined when it names no single choice. */
  named: (reply: string) => T | undefined
  /** The line above after a reply that named no choice: what to do first, so a cut takes the echoed reply and not the instruction. */
  notice: (echoed: string) => string
}

const singleLine = (text: string) => text.replace(/\s+/g, ' ')

/**
 * What the engine draws in two columns: East Asian wide and fullwidth characters, emoji drawn as pictures, and the symbols below that it draws wide though their width is narrow.
 *
 * Those symbols and the extra ranges come from drawing every assigned character of the basic and supplementary planes through the engine, not from the Unicode width tables.
 */
const WIDE_CHARACTER =
  /[\u1100-\u115F\u17A4\u17D8\u2329\u232A\u2630-\u2637\u268A-\u268F\u2E3A\u2E3B\u2E80-\uA4CF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6\u{16FE0}-\u{18DFF}\u{1AFF0}-\u{1B2FF}\u{1D300}-\u{1D376}\u{1F200}-\u{1F2FF}\u{1F900}-\u{1F9FF}\u{20000}-\u{3FFFD}]|[\p{Emoji_Presentation}\p{Emoji_Modifier_Base}]/u
/**
 * What the engine was seen to draw in no column of its own: the nonspacing marks and a few format characters.
 *
 * The engine takes some marks and format characters into a column (spacing marks, the keycap enclosure, some format characters beyond the basic plane), so every other one counts a column here.
 */
const NO_COLUMN_CHARACTER = /[\p{Mn}\u00AD\u061C\u180E\u200B-\u200F\u202A\u2060\u2066\uFEFF]/u
/** What the engine draws in two columns when the emoji variation selector follows, though it draws it in one alone. */
const PICTOGRAPH = /\p{Extended_Pictographic}/u
const EMOJI_VARIATION = '\uFE0F'

/**
 * The terminal columns one character takes: no package measures them here, and counting a character wider than the engine does only cuts a row sooner.
 *
 * @param {readonly string[]} characters - The characters of one line.
 * @param {number} index - The position of the character measured.
 * @returns {number} Its columns, 0 to 2.
 */
function columnsAt(characters: readonly string[], index: number): number {
  const character = characters[index] ?? ''
  if (NO_COLUMN_CHARACTER.test(character)) return 0
  if (WIDE_CHARACTER.test(character)) return 2

  return PICTOGRAPH.test(character) && characters[index + 1] === EMOJI_VARIATION ? 2 : 1
}

/**
 * The text cut to `room` terminal columns, an ellipsis in the last column in place of the rest.
 *
 * @param {string} text - One line of text.
 * @param {number} room - The columns the text may take.
 * @returns {string} The text itself when it fits, else its start in whole characters followed by the ellipsis.
 */
export function cutAt(text: string, room: number): string {
  const characters = [...text]
  const widths = characters.map((_, index) => columnsAt(characters, index))
  if (widths.reduce((total, width) => total + width, 0) <= room) return text
  let used = 0
  let kept = 0
  while (kept < characters.length && used + (widths[kept] ?? 0) <= room - 1) {
    used += widths[kept] ?? 0
    kept += 1
  }

  return `${characters.slice(0, kept).join('')}\u2026`
}

/**
 * Asks one dialog until a reply names a choice.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Round} round - The round being asked.
 * @param {Prompt<T>} prompt - The dialog to ask and how its replies are read.
 * @returns {Promise<Outcome<T>>} The value the reply named, a dismissal, or that replies kept naming no single choice.
 */
async function askUntilNamed<T>($: Host, round: Round, prompt: Prompt<T>): Promise<Outcome<T>> {
  let notice: string | undefined
  for (let unnamed = 0; unnamed < MOST_UNNAMED_REPLIES; unnamed += 1) {
    asking = { title: round.title, question: prompt.question, header: prompt.header, listed: prompt.listed, notice }
    let reply: string
    try {
      reply = await $.ui.ask(prompt.question, { options: prompt.labels, header: prompt.header })
    } catch {
      return { kind: 'dismissed' }
    }
    const value = prompt.named(reply)
    if (value !== undefined) return { kind: 'named', value }
    notice = prompt.notice(cutAt(singleLine(reply), ECHOED_REPLY))
  }

  return { kind: 'unresolved' }
}

/**
 * Asks one question in the engine's dialog until a reply names one option.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Round} round - The round being asked.
 * @param {number} index - The question's position in the round.
 * @returns {Promise<Outcome<string>>} The id of the option chosen, a dismissal, or that replies kept naming no single option.
 */
async function askQuestion($: Host, round: Round, index: number): Promise<Outcome<string>> {
  const question = round.questions[index]
  if (question === undefined) return { kind: 'dismissed' }
  const shown = dialogOptions(question)

  return askUntilNamed($, round, {
    question: question.title,
    header: `${index + 1} of ${round.questions.length}`.slice(0, HEADER_COLUMNS),
    labels: shown.map(option => label(question, option)),
    listed: question.options.length > DIALOG_OPTIONS ? question.options.map(option => `${option.id}) ${option.label}`) : [],
    named: reply => namedOption(question, shown, reply)?.id,
    notice: echoed => `Type the id of one option: "${echoed}" named no option, or more than one`,
  })
}

/** A question of the round with the option it recommends. */
type Recommendation = { question: Question; option: Option }

/** The recommended option of every question, or undefined when a question has none or the round is not one to offer all of. */
function recommendations(round: Round): Recommendation[] | undefined {
  if (round.questions.length < OFFER_LEAST_QUESTIONS || round.questions.length > OFFER_MOST_QUESTIONS) return undefined
  const found = round.questions.map(question => ({ question, option: question.options.find(option => option.id === question.recommended) }))

  return found.every((each): each is Recommendation => each.option !== undefined) ? found : undefined
}

/** What the owner chose of the offer: every recommendation, or the questions one by one. */
type Offered = 'accept' | 'review'

/**
 * Asks once whether to accept every recommendation, with each question and its recommended option drawn above the dialog.
 *
 * A reply names a choice only as one of the two labels, as typed or trimmed: the offer has no ids and no other labels, so `namedOption` has nothing more to match.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Round} round - The round being offered.
 * @param {readonly Recommendation[]} recommended - Every question with its recommended option.
 * @returns {Promise<Outcome<Offered>>} The choice made, a dismissal, or that replies kept naming neither choice.
 */
function askOffer($: Host, round: Round, recommended: readonly Recommendation[]): Promise<Outcome<Offered>> {
  const accept = `Accept all ${recommended.length}${STAR}`

  return askUntilNamed($, round, {
    question: `Accept all ${recommended.length} recommended answers?`,
    header: OFFER_HEADER,
    labels: [accept, REVIEW],
    listed: recommended.map(({ question, option }, index) => `${index + 1}. ${question.title} \u2192 ${option.label}`),
    named: reply => {
      const typed = [reply, reply.trim()].find(text => text === accept || text === REVIEW)

      return typed === undefined ? undefined : typed === accept ? 'accept' : 'review'
    },
    notice: echoed => `Pick one of the two labels: "${echoed}" named neither choice`,
  })
}

/**
 * Runs the round in the engine's own dialog: one offer to accept every recommendation where each question has one, then one question at a time.
 *
 * An answer exists once the owner chose or typed an option, or accepted the offer that listed the recommendations; a dismissed dialog ends the round as cancelled with the answers given before it.
 * Replies that keep naming no single choice end it in an error, which is not a cancellation.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Round} round - The round to ask.
 * @returns {Promise<RoundResult>} The answers in question order, cancelled when a dialog was dismissed.
 * @throws {Error} When replies to the offer or to one question kept naming no single choice, naming it and the answers given.
 */
export async function askRound($: Host, round: Round): Promise<RoundResult> {
  const answers: Answer[] = []
  try {
    const recommended = recommendations(round)
    if (recommended !== undefined) {
      const offered = await askOffer($, round, recommended)
      if (offered.kind === 'dismissed') return { cancelled: true, answers }
      if (offered.kind === 'unresolved') throw new Error(`the offer to accept every recommended answer was not answered: ${MOST_UNNAMED_REPLIES} replies named neither choice`)
      if (offered.value === 'accept') return { cancelled: false, answers: recommended.map(({ question, option }) => ({ id: question.id, choice: option.id })) }
    }
    for (const [index, question] of round.questions.entries()) {
      const asked = await askQuestion($, round, index)
      if (asked.kind === 'dismissed') return { cancelled: true, answers }
      if (asked.kind === 'unresolved') throw new Error(`question ${question.id} was not answered: ${MOST_UNNAMED_REPLIES} replies named no single option; answers given: ${JSON.stringify(answers)}`)
      answers.push({ id: question.id, choice: asked.value })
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

/**
 * What is drawn above the dialog: the round's title, what the dialog cannot hold itself, and the line for a reply that named no choice.
 *
 * Each row is one line, cut so that all of them count within the rows the engine allows above a dialog.
 *
 * @param {Asking} current - The dialog being asked.
 * @returns {string[]} The rows, one line each.
 */
function aboveRows(current: Asking): string[] {
  const rows = [...(current.title === undefined ? [] : [current.title]), ...current.listed, ...(current.notice === undefined ? [] : [current.notice])].map(singleLine)
  const columns = Math.max(1, Math.floor(ROWS_ABOVE / Math.max(1, rows.length))) * ROW_COLUMNS - 1

  return rows.map(row => cutAt(row, columns))
}

/**
 * Draws the round's title, the rows the dialog cannot hold (the options beyond its four, or the offer's questions) and the notice for a reply that named no choice above the dialog of this plugin's round.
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
