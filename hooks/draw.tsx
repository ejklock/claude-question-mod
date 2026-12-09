import type { Elements } from 'claude-code'

import { acceptedAnswers, givenAnswers, selectedChoice } from '../core/round'
import type { Answer, Question } from '../core/round'
import type { PendingRound } from '../types'

type Terminal = Elements['terminal']

/** What a press on the drawn buttons does to the stored round; the pane decides, the drawing only raises them. */
export type Presses = {
  choose: (index: number) => Promise<void>
  back: () => Promise<void>
  next: () => Promise<void>
  send: () => Promise<void>
}

/** Everything a page or the summary is drawn from. */
export type Drawing = {
  /** The elements the drawing uses, as the engine resolves them for the pane. */
  elements: Pick<Terminal, 'Box' | 'Button' | 'Markdown' | 'Progress' | 'Text'>
  pending: PendingRound
  presses: Presses
  /** The option under the cursor on the page shown, by position. */
  cursor: number
}

/** The theme keys the pane colors text with: the accent, an answer given and an answer missing; no key is the terminal's default foreground. */
type Tone = 'suggestion' | 'success' | 'warning' | undefined

const ACCENT = 'suggestion'

/** The color prop of a tone, and no prop at all for the default foreground. */
const colored = (tone: Tone) => (tone === undefined ? {} : { color: tone })

/** The width of the progress bar in the header, so a long round title wraps in the room that is left. */
const PROGRESS_COLUMNS = 24
/** Cells between the header's parts and between a summary row's parts. */
const COLUMN_GAP = 2
/** Cells between the buttons of a row; a row with no gap is drawn with them touching. */
const BUTTON_GAP = 2
/** Blank rows between the content and the buttons, and between the buttons and the shortcut line. */
const FOOTER_GAP_ROWS = 1
/** Blank rows between the question title and the first option. */
const TITLE_GAP_ROWS = 1
/** Blank rows between the question title and its context. */
const CONTEXT_GAP_ROWS = 1
/** Cells between the spine, the button and the word `recommended` of an option row. */
const OPTION_ROW_GAP = 1
/** The cells of the mark before an option label, `●` or `○`, and the space after it. */
const MARK_CELLS = 2
/** The cells the summary gives each question's title before its answer. */
const SUMMARY_TITLE_COLUMNS = 24
/** The accent spine drawn before the option under the cursor, and the blank of the same width before the others. */
const SPINE = '▌'
const NO_SPINE = ' '
/** The cells a description is indented by, so it starts under the label: past the spine, the gap and the mark. */
const DESCRIPTION_INDENT = SPINE.length + OPTION_ROW_GAP + MARK_CELLS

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
function cutAt(text: string, room: number): string {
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

const hasGiven = (pending: PendingRound, question: Question) => pending.given.some(answer => answer.id === question.id)

function optionLabel(question: Question, given: readonly Answer[], index: number): string {
  const option = question.options[index]
  const isSelected = option?.id === selectedChoice(question, given)

  return `${isSelected ? '●' : '○'} ${option?.label ?? ''}`
}

/** One line of shortcuts, each key in the accent and its word in the default foreground, the pairs apart by a dot. */
function shortcutLine(Text: Drawing['elements']['Text'], shortcuts: ReadonlyArray<readonly [key: string, word: string]>) {
  return (
    <Text>
      {shortcuts.flatMap(([key, word], index) => [
        ...(index > 0 ? [' · '] : []),
        <Text key={key} color={ACCENT}>
          {key}
        </Text>,
        ` ${word}`,
      ])}
    </Text>
  )
}

function header({ elements: { Box, Progress, Text }, pending }: Drawing) {
  const { round, given } = pending
  const answered = givenAnswers(round, given).length
  const total = round.questions.length

  return (
    <Box justifyContent="space-between" gap={COLUMN_GAP}>
      {round.title !== undefined && (
        <Text bold color={ACCENT}>
          {round.title}
        </Text>
      )}
      <Box width={PROGRESS_COLUMNS}>
        <Progress label="Answered" value={answered} max={total} valueText={`${answered} / ${total}`} color={ACCENT} />
      </Box>
    </Box>
  )
}

/** One option: the spine in the accent when it is the one under the cursor, then its button marked `●` when chosen, then the word `recommended` after the recommended label. */
function optionRow({ elements: { Box, Button, Text }, pending, presses, cursor }: Drawing, question: Question, index: number) {
  const option = question.options[index]
  const isUnderCursor = index === cursor

  return (
    <Box key={`option-row-${index}`} gap={OPTION_ROW_GAP}>
      <Text {...colored(isUnderCursor ? ACCENT : undefined)}>{isUnderCursor ? SPINE : NO_SPINE}</Text>
      <Button key={`option-${index}`} plain hotkey={String(index + 1)} label={optionLabel(question, pending.given, index)} onPress={() => presses.choose(index)} />
      {option?.id === question.recommended && <Text italic>recommended</Text>}
    </Box>
  )
}

/** One option as the row of its button, with its description wrapped under the label when it has one. */
function optionBlock(drawing: Drawing, question: Question, index: number) {
  const { Box, Text } = drawing.elements
  const description = question.options[index]?.description
  if (description === undefined || description === '') return optionRow(drawing, question, index)

  return (
    <Box key={`option-block-${index}`} flexDirection="column">
      {optionRow(drawing, question, index)}
      <Box marginLeft={DESCRIPTION_INDENT}>
        <Text wrap="wrap">{description}</Text>
      </Box>
    </Box>
  )
}

/**
 * Draws the page of the question the stored round is on.
 *
 * One column at every width: the header, the place line, the question and its options. A blank row follows the question title, then the context when the question has one, drawn by the engine's Markdown, then a blank row before the first option. Each option is a row apart from the next by a blank row: the accent spine before the one under the cursor, which the arrows move without choosing, `●` for the chosen or recommended option and `○` for the others, and the word `recommended` after the recommended label. A description the option has is wrapped under its label, indented past the spine and the mark, in the default foreground. A digit, a click or Enter picks an option. A blank row stands above the buttons and another between the buttons and the shortcut line.
 *
 * @param {Drawing} drawing - The elements, the stored round and what a press does.
 * @param {Question} question - The question on the page.
 * @returns The tree to draw in the pane.
 */
export function drawPage(drawing: Drawing, question: Question) {
  const { Box, Button, Markdown, Text } = drawing.elements
  const { page, round } = drawing.pending

  return (
    <Box flexDirection="column" gap={1}>
      {header(drawing)}
      <Box flexDirection="column">
        <Text>{`Question ${page + 1} of ${round.questions.length}`}</Text>
        <Text bold wrap="wrap">
          {question.title}
        </Text>
        {question.context !== undefined && question.context !== '' && (
          <Box marginTop={CONTEXT_GAP_ROWS}>
            <Markdown text={question.context} />
          </Box>
        )}
        <Box flexDirection="column" gap={1} marginTop={TITLE_GAP_ROWS}>
          {question.options.map((_, index) => optionBlock(drawing, question, index))}
        </Box>
        <Box justifyContent="space-between" gap={BUTTON_GAP} marginTop={FOOTER_GAP_ROWS} marginBottom={FOOTER_GAP_ROWS}>
          <Button key="back" variant="secondary" hotkey="p" label="← Back" onPress={() => drawing.presses.back()} />
          <Button key="accept" variant="primary" hotkey="n" label="Next →" onPress={() => drawing.presses.next()} />
        </Box>
        {shortcutLine(Text, [['↑↓', 'move'], [`1-${question.options.length}`, 'pick'], ['Enter', 'pick'], ['→', 'skip'], ['Esc', 'close']])}
      </Box>
    </Box>
  )
}

function summaryRow(drawing: Drawing, question: Question, index: number) {
  const { Box, Text } = drawing.elements
  const { pending } = drawing
  const choice = selectedChoice(question, pending.given)
  const label = question.options.find(option => option.id === choice)?.label
  const isGiven = hasGiven(pending, question)
  const standing = isGiven || label === undefined ? '' : '(recommended)'
  const unopened = pending.opened.includes(index) ? '' : '(not opened)'
  const note = [standing, unopened].filter(part => part !== '').join(' ')

  return (
    <Box key={`summary-${index}`} gap={COLUMN_GAP}>
      <Box width={SUMMARY_TITLE_COLUMNS}>
        <Text>{cutAt(singleLine(question.title), SUMMARY_TITLE_COLUMNS)}</Text>
      </Box>
      {label === undefined ? <Text color="warning">— not answered</Text> : <Text bold>{label}</Text>}
      {note !== '' && <Text italic>{note}</Text>}
    </Box>
  )
}

/**
 * Draws the summary the stored round is on.
 *
 * The same header as a page, in one column at every width; a heading, then per question a row of two columns: its title cut to one shared width in the default foreground, and the answer in bold with a missing one in the warning color and, in italic, a note when the answer is a recommendation not chosen or the page was never opened. A blank row stands between the buttons and the shortcut line.
 *
 * @param {Drawing} drawing - The elements, the stored round and what a press does.
 * @returns The tree to draw in the pane.
 */
export function drawSummary(drawing: Drawing) {
  const { Box, Button, Text } = drawing.elements
  const { round, given } = drawing.pending
  const unanswered = acceptedAnswers(round, given)

  return (
    <Box flexDirection="column" gap={1}>
      {header(drawing)}
      <Box flexDirection="column">
        <Box flexDirection="column" gap={1}>
          <Text bold>Review your answers</Text>
          <Box flexDirection="column">
            {round.questions.map((question, index) => summaryRow(drawing, question, index))}
            {!unanswered.isComplete && <Text color="warning">{`Cannot send yet: answer ${unanswered.unanswered.join(', ')}`}</Text>}
          </Box>
          <Box justifyContent="space-between" gap={BUTTON_GAP} marginBottom={FOOTER_GAP_ROWS}>
            <Button key="back" variant="secondary" hotkey="p" label="← Back" onPress={() => drawing.presses.back()} />
            <Button key="send" variant="primary" hotkey="s" dimColor={!unanswered.isComplete} label="Send answers" onPress={() => drawing.presses.send()} />
          </Box>
        </Box>
        {shortcutLine(Text, [['Enter', 'send'], ['←', 'back'], ['Esc', 'close']])}
      </Box>
    </Box>
  )
}
