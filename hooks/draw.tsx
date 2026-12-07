import type { Elements } from 'claude-code'

import { acceptedAnswers, givenAnswers, selectedChoice } from '../core/round'
import type { Answer, Question } from '../core/round'
import type { PendingRound } from '../types'
import { cutAt } from './dialog'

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
  elements: Pick<Terminal, 'Box' | 'Button' | 'Progress' | 'Text'>
  pending: PendingRound
  /** The cells across the pane's body, as the engine reports them for this very draw. */
  columns: number
  presses: Presses
}

/** The theme keys the pane colors text with: the accent, an answer given and an answer missing; no key is the terminal's default foreground. */
type Tone = 'suggestion' | 'success' | 'warning' | undefined

const ACCENT = 'suggestion'

/** The color prop of a tone, and no prop at all for the default foreground. */
const colored = (tone: Tone) => (tone === undefined ? {} : { color: tone })

/** From this many body columns the question list stands beside the question. */
const TWO_COLUMNS_FROM = 100
const LIST_COLUMNS = 30
/** The width of the progress bar in the header, so a long round title wraps in the room that is left. */
const PROGRESS_COLUMNS = 24
/** The cells the list's border and padding take from its width. */
const LIST_CHROME = 4
/** Cells between the columns, and between the header's parts. */
const COLUMN_GAP = 2
/** Cells between the buttons of a row; a row with no gap is drawn with them touching. */
const BUTTON_GAP = 2
const SUMMARY_ENTRY = 'Summary & send'

const singleLine = (text: string) => text.replace(/\s+/g, ' ')

const hasGiven = (pending: PendingRound, question: Question) => pending.given.some(answer => answer.id === question.id)

function optionLabel(question: Question, given: readonly Answer[], index: number): string {
  const option = question.options[index]
  const isSelected = option?.id === selectedChoice(question, given)

  return `${isSelected ? '●' : '○'} ${option?.label ?? ''}${option?.id === question.recommended ? ' ★' : ''}`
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

/** The mark before a question in the list: the current page, an answer given, or on the summary an answer missing altogether. */
function listMark(question: Question, index: number, pending: PendingRound): { mark: string; tone: Tone } {
  if (index === pending.page) return { mark: '▸', tone: ACCENT }
  if (hasGiven(pending, question)) return { mark: '✓', tone: 'success' }
  const isMissing = pending.page === pending.round.questions.length && selectedChoice(question, pending.given) === undefined

  return isMissing ? { mark: '✗', tone: 'warning' } : { mark: ' ', tone: undefined }
}

function list({ elements: { Box, Text }, pending }: Drawing) {
  const { round, page } = pending
  const isOnSummary = page === round.questions.length

  return (
    <Box flexDirection="column" width={LIST_COLUMNS} borderStyle="round" borderColor="subtle" paddingX={1}>
      <Text>Questions</Text>
      {round.questions.map((question, index) => {
        const { mark, tone } = listMark(question, index, pending)
        const prefix = `${mark} ${index + 1} `

        return (
          <Text {...colored(tone)} bold={index === page}>
            {`${prefix}${cutAt(singleLine(question.title), LIST_COLUMNS - LIST_CHROME - prefix.length)}`}
          </Text>
        )
      })}
      <Text {...colored(isOnSummary ? ACCENT : undefined)} bold={isOnSummary}>
        {`${isOnSummary ? '▸' : ' '} ${SUMMARY_ENTRY}`}
      </Text>
    </Box>
  )
}

/** The page's content beside the list from the width that has room for it, else alone. */
function withList(drawing: Drawing, content: ReturnType<Terminal['Box']>) {
  const { Box } = drawing.elements
  if (drawing.columns < TWO_COLUMNS_FROM) return content

  return (
    <Box gap={COLUMN_GAP}>
      {list(drawing)}
      {content}
    </Box>
  )
}

function card({ elements: { Box, Button }, pending, presses }: Drawing, question: Question, index: number) {
  const isSelected = question.options[index]?.id === selectedChoice(question, pending.given)

  return (
    <Box borderStyle="round" borderColor={isSelected ? ACCENT : 'subtle'} borderDimColor={!isSelected} paddingX={1}>
      <Button key={`option-${index}`} plain hotkey={String(index + 1)} label={optionLabel(question, pending.given, index)} onPress={() => presses.choose(index)} />
    </Box>
  )
}

/**
 * Draws the page of the question the stored round is on.
 *
 * From 100 body columns the question list stands to the left of the question; below, the question fills the pane. Each option is a bordered card, the chosen one's border in the accent.
 *
 * @param {Drawing} drawing - The elements, the stored round, the body columns and what a press does.
 * @param {Question} question - The question on the page.
 * @returns The tree to draw in the pane.
 */
export function drawPage(drawing: Drawing, question: Question) {
  const { Box, Button, Text } = drawing.elements
  const { page, round } = drawing.pending

  return (
    <Box flexDirection="column" gap={1}>
      {header(drawing)}
      {withList(
        drawing,
        <Box flexDirection="column" flexGrow={1}>
          <Text>{`Question ${page + 1} of ${round.questions.length}`}</Text>
          <Text bold wrap="wrap">
            {question.title}
          </Text>
          {question.options.map((_, index) => card(drawing, question, index))}
          <Box justifyContent="space-between" gap={BUTTON_GAP}>
            <Button key="back" variant="secondary" hotkey="p" label="← Back" onPress={() => drawing.presses.back()} />
            <Button key="accept" variant="primary" hotkey="n" label="Next →" onPress={() => drawing.presses.next()} />
          </Box>
          {shortcutLine(Text, [['↑↓', 'choose'], [`1-${question.options.length}`, 'pick'], ['Enter', 'next'], ['Esc', 'close']])}
        </Box>,
      )}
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
  const { mark, tone } = isGiven ? { mark: '✓', tone: 'success' as const } : label === undefined ? { mark: '✗', tone: 'warning' as const } : { mark: '•', tone: undefined }

  return (
    <Box key={`summary-${index}`} gap={1}>
      <Text {...colored(tone)}>{mark}</Text>
      <Text>{`${index + 1}. ${question.title} →`}</Text>
      {label === undefined ? <Text color="warning">needs an answer</Text> : <Text color={ACCENT}>{label}</Text>}
      {note !== '' && <Text>{note}</Text>}
    </Box>
  )
}

/**
 * Draws the summary the stored round is on.
 *
 * The same header and, from 100 body columns, the same list as a page; per question its title in the default foreground and the chosen option in the accent, a missing answer in the warning color.
 *
 * @param {Drawing} drawing - The elements, the stored round, the body columns and what a press does.
 * @returns The tree to draw in the pane.
 */
export function drawSummary(drawing: Drawing) {
  const { Box, Button, Text } = drawing.elements
  const { round, given } = drawing.pending
  const unanswered = acceptedAnswers(round, given)

  return (
    <Box flexDirection="column" gap={1}>
      {header(drawing)}
      {withList(
        drawing,
        <Box flexDirection="column" flexGrow={1}>
          <Text bold>Summary</Text>
          {round.questions.map((question, index) => summaryRow(drawing, question, index))}
          {!unanswered.isComplete && <Text color="warning">{`Cannot send yet: answer ${unanswered.unanswered.join(', ')}`}</Text>}
          <Box justifyContent="space-between" gap={BUTTON_GAP}>
            <Button key="back" variant="secondary" hotkey="p" label="← Back" onPress={() => drawing.presses.back()} />
            <Button key="send" variant="primary" hotkey="s" dimColor={!unanswered.isComplete} label="Send" onPress={() => drawing.presses.send()} />
          </Box>
          {shortcutLine(Text, [['Enter', 'send'], ['←', 'back'], ['Esc', 'close']])}
        </Box>,
      )}
    </Box>
  )
}
