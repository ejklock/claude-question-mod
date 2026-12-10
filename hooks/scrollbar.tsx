import type { Elements, RenderElement } from 'claude-code'

import type { Option, Question, Round } from '../core/round'

type Terminal = Elements['terminal']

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

/** The columns the scrollbar takes at the right edge of the body. */
const BAR_COLUMNS = 1
/** The cells a description is indented by in the drawing: the spine, the gap and the mark of its option. */
const DESCRIPTION_INDENT_COLUMNS = 4
const TRACK = '│'
const THUMB = '┃'
const ACCENT = 'suggestion'

/** The columns a context and a description wrap at when estimating the rows of a page. */
export type Wrap = {
  context: number
  description: number
}

/**
 * The columns the pane's width is assumed to give a context and a description before it is known. The engine docks the pane at most 45% of the terminal, so this is that share of the narrowest terminal the pane is drawn in (144 columns), less the indent of a description; asking for more rows than the text takes is harmless, since the engine caps the rows and the body scrolls.
 */
export const OPENING_WRAP: Wrap = { context: 60, description: 60 }

/**
 * The columns a context and a description wrap at in a body of a known width that carries the scrollbar.
 *
 * @param {number} bodyColumns - The columns the body has.
 * @returns {Wrap} The columns left for a context, and for a description under its indent.
 */
export const wrapAt = (bodyColumns: number): Wrap => ({ context: Math.max(1, bodyColumns - BAR_COLUMNS), description: Math.max(1, bodyColumns - BAR_COLUMNS - DESCRIPTION_INDENT_COLUMNS) })

/** The rows a text takes wrapped at `columns`: each of its lines at least one, none for an empty text. */
export const wrappedRows = (text: string | undefined, columns: number) => (text === undefined || text === '' ? 0 : text.split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / columns)), 0))

/**
 * Rows the page of a question takes: the chrome, the context with its blank row, and the options with the blank row between them and the wrapped rows of their descriptions.
 *
 * @param {Question} question - The question on the page.
 * @param {Wrap} wrap - The columns its texts wrap at.
 * @returns {number} The estimate of the page's rows.
 */
export function pageRows(question: Question, wrap: Wrap = OPENING_WRAP): number {
  const context = question.context === undefined || question.context === '' ? 0 : CONTEXT_GAP_ROWS + wrappedRows(question.context, wrap.context)
  const descriptions = question.options.reduce((rows: number, option: Option) => rows + wrappedRows(option.description, wrap.description), 0)

  return question.options.length * OPTION_ROWS + (question.options.length - 1) * OPTION_GAP_ROWS + descriptions + context + PAGE_CHROME_ROWS
}

/**
 * Rows the summary of a round takes: the chrome, with the focus line and the warning line it may carry, and a row per question.
 *
 * @param {Round} round - The round summarized.
 * @returns {number} The estimate of the summary's rows.
 */
export const summaryRows = (round: Round): number => round.questions.length + SUMMARY_CHROME_ROWS

/** Where the thumb of a scrollbar sits and how long it is. */
export type Thumb = {
  /** The first row of the thumb, counted from the top of the content. */
  first: number
  /** The rows the thumb covers, at least one. */
  length: number
}

/**
 * Places the thumb of a scrollbar by the window's share of the content.
 *
 * @param {number} contentRows - The rows the content has.
 * @param {number} bodyRows - The rows the window shows at once.
 * @param {number} offset - The first content row the window shows.
 * @returns {Thumb | undefined} The thumb, as long as the window's share of the content and as far down as the window is along its way; undefined when the content fits the window.
 */
export function thumbPlacement(contentRows: number, bodyRows: number, offset: number): Thumb | undefined {
  if (contentRows <= bodyRows || bodyRows <= 0) return undefined
  const length = Math.min(bodyRows, Math.max(1, Math.round((bodyRows * bodyRows) / contentRows)))
  const scrolled = Math.min(1, Math.max(0, offset / (contentRows - bodyRows)))

  return { first: offset + Math.round((bodyRows - length) * scrolled), length }
}

/** What a scrollbar needs to know about the window it stands for. */
export type Window = {
  /** The first content row the window shows. */
  offset: number
  /** The rows the window shows at once. */
  bodyRows: number
  /** The rows the content has. */
  contentRows: number
}

/**
 * Draws the content with a scrollbar at its right edge when the content is taller than the window.
 *
 * The bar is part of the tree the engine scrolls, so it is drawn from the top of the content down to the window's last row: `offset + bodyRows` rows, which never reach past the content. A blank track `│` fills the column and the thumb `┃` in the accent stands on the rows the placement gives it. Content that fits is returned as it is, with no column taken.
 *
 * @param {Pick<Terminal, 'Box' | 'Text'>} elements - The elements the engine resolves for the pane.
 * @param {Window} window - The window over the content.
 * @param {RenderElement} content - The tree to draw beside the bar.
 * @returns {RenderElement} The content, or a row of the content and the bar.
 */
export function withScrollbar({ Box, Text }: Pick<Terminal, 'Box' | 'Text'>, window: Window, content: RenderElement) {
  const thumb = thumbPlacement(window.contentRows, window.bodyRows, window.offset)
  if (thumb === undefined) return content
  const rows = Array.from({ length: window.offset + window.bodyRows }, (_, row) =>
    row >= thumb.first && row < thumb.first + thumb.length ? (
      <Text key={`scrollbar-${row}`} color={ACCENT}>
        {THUMB}
      </Text>
    ) : (
      <Text key={`scrollbar-${row}`}>{TRACK}</Text>
    ),
  )

  return (
    <Box>
      <Box flexGrow={1}>{content}</Box>
      <Box flexDirection="column" flexShrink={0}>
        {rows}
      </Box>
    </Box>
  )
}
