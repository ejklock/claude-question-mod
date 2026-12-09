import type { Elements } from 'claude-code'

type Terminal = Elements['terminal']

/** The theme keys the panes color text with: the accent, an answer given and an answer missing; no key is the terminal's default foreground. */
export type Tone = 'suggestion' | 'success' | 'warning' | undefined

/** The theme key of the accent: the spine, the headings and the shortcut keys. */
export const ACCENT = 'suggestion'

/** The color prop of a tone, and no prop at all for the default foreground. */
export const colored = (tone: Tone) => (tone === undefined ? {} : { color: tone })

/** The accent spine drawn before the option under the cursor, and the blank of the same width before the others. */
export const SPINE = '▌'
export const NO_SPINE = ' '

/** Cells between the spine, the button and the word `recommended` of an option row. */
export const OPTION_ROW_GAP = 1

/** The line that says how to give a pane the keyboard, drawn while it lacks it. */
const FOCUS_HINT = 'Click here or press ctrl+x tab to answer'

/**
 * The first line of a pane that does not have the keyboard: how to give it the keys, in bold inverse.
 *
 * @param {Terminal['Text']} Text - The engine's Text element.
 * @returns The line to draw.
 */
export function focusHint(Text: Terminal['Text']) {
  return (
    <Text bold inverse>
      {FOCUS_HINT}
    </Text>
  )
}

/**
 * One line of shortcuts, each key in the accent and its word in the default foreground, the pairs apart by a dot.
 *
 * @param {Terminal['Text']} Text - The engine's Text element.
 * @param {ReadonlyArray<readonly [key: string, word: string]>} shortcuts - The keys and what each does, in order.
 * @returns The line to draw.
 */
export function shortcutLine(Text: Terminal['Text'], shortcuts: ReadonlyArray<readonly [key: string, word: string]>) {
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

/** What a pane gives the shared option row to draw. */
export type OptionRow = {
  /** The key of the row, and the key of its button. */
  rowKey: string
  buttonKey: string
  /** The button's label, with its `●` or `○` mark. */
  label: string
  isUnderCursor: boolean
  isRecommended: boolean
  /** The key that presses the button; none for a button that carries no digit. */
  hotkey?: string
  onPress: () => Promise<void>
}

/**
 * One option as a row: the spine in the accent when it is the one under the cursor, then its button, then the word `recommended` in italic after the recommended label.
 *
 * @param {Pick<Terminal, 'Box' | 'Button' | 'Text'>} elements - The elements the row is drawn with.
 * @param {OptionRow} row - The label, the cursor and recommendation marks, the hotkey and the press.
 * @returns The row to draw.
 */
export function optionRow({ Box, Button, Text }: Pick<Terminal, 'Box' | 'Button' | 'Text'>, row: OptionRow) {
  const { rowKey, buttonKey, label, isUnderCursor, isRecommended, hotkey, onPress } = row

  return (
    <Box key={rowKey} gap={OPTION_ROW_GAP}>
      <Text {...colored(isUnderCursor ? ACCENT : undefined)}>{isUnderCursor ? SPINE : NO_SPINE}</Text>
      <Button key={buttonKey} plain {...(hotkey === undefined ? {} : { hotkey })} label={label} onPress={onPress} />
      {isRecommended && <Text italic>recommended</Text>}
    </Box>
  )
}
