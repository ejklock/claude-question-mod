import { atom, read, update } from 'claude-code'
import type { ClientKeyEvent, Hook, On } from 'claude-code'

import { acceptedAnswers, selectedChoice } from '../core/round'
import type { Answer, Question, Round } from '../core/round'
import type { PendingRound } from '../types'

type Host = Parameters<Hook<'ui.render'>>[0]

/** What a key or a press does in the pane. */
export type PaneAction = 'previous-option' | 'next-option' | 'accept' | 'back' | 'forward' | 'summary'

export const PANE_ID = 'question-round'

/** The round the pane is paging through; empty while no round is open. */
const pendingRound = atom({ plugin: 'question-round', key: 'pending' } as const, {}, { shape: 'pending-1' })

const KEY_ACTIONS: ReadonlyMap<string, PaneAction> = new Map([
  ['up', 'previous-option'],
  ['down', 'next-option'],
  ['return', 'accept'],
  ['left', 'back'],
  ['right', 'forward'],
  ['end', 'summary'],
])

/** The keys the pane takes, as `ui.key` names them. */
export const PANE_KEYS: readonly string[] = [...KEY_ACTIONS.keys()]

/**
 * The action a key stands for in the pane.
 *
 * @param {string} key - The key's name as `ui.key` carries it.
 * @returns {PaneAction | undefined} The action, or undefined for a key the pane leaves alone.
 */
export function keyAction(key: string): PaneAction | undefined {
  return KEY_ACTIONS.get(key)
}

/**
 * The action a key press stands for in the pane, with no modifier held.
 *
 * @param {ClientKeyEvent} event - The key as `ui.key` carries it, with the modifiers held.
 * @returns {PaneAction | undefined} The action, or undefined for a key the pane leaves alone or one pressed with a modifier.
 */
export function paneKeyAction(event: ClientKeyEvent): PaneAction | undefined {
  return event.ctrl === true || event.meta === true || event.shift === true ? undefined : keyAction(event.key)
}

/**
 * The state of a round just opened: its first page shown, nothing given.
 *
 * @param {Round} round - The round to page through.
 * @param {string} callId - The tool call that holds the round open.
 * @returns {PendingRound} The state to store.
 */
export function startPending(round: Round, callId: string): PendingRound {
  return { callId, round, page: 0, given: [], opened: [0] }
}

const summaryPage = (pending: PendingRound) => pending.round.questions.length

function moveTo(pending: PendingRound, page: number): PendingRound {
  return pending.opened.includes(page) ? { ...pending, page } : { ...pending, page, opened: [...pending.opened, page] }
}

function withChoice(given: readonly Answer[], id: string, choice: string): Answer[] {
  return [...given.filter(answer => answer.id !== id), { id, choice }]
}

/**
 * Gives the option at `index` on the page shown; the summary and an index past the options change nothing.
 *
 * @param {PendingRound} pending - The state to change.
 * @param {number} index - The option's position on the page.
 * @returns {PendingRound} The state with the option chosen.
 */
export function choose(pending: PendingRound, index: number): PendingRound {
  const question = pending.round.questions[pending.page]
  const option = question?.options[index]

  return question === undefined || option === undefined ? pending : { ...pending, given: withChoice(pending.given, question.id, option.id) }
}

const selectedIndex = (question: Question, given: readonly Answer[]) => question.options.findIndex(option => option.id === selectedChoice(question, given))

function neighbourOption(question: Question, current: number, direction: 'previous' | 'next'): number {
  const last = question.options.length - 1
  if (direction === 'next') return current < 0 ? 0 : Math.min(last, current + 1)

  return current < 0 ? last : Math.max(0, current - 1)
}

/** Moves the selection one option; a move that stays where it was changes nothing, so the standing recommendation is not taken as given. */
function moveSelection(pending: PendingRound, question: Question, direction: 'previous' | 'next'): PendingRound {
  const current = selectedIndex(question, pending.given)
  const target = neighbourOption(question, current, direction)

  return target === current ? pending : choose(pending, target)
}

function accept(pending: PendingRound, question: Question | undefined): PendingRound {
  if (question === undefined) return acceptedAnswers(pending.round, pending.given).isComplete ? { ...pending, isSending: true } : pending
  const choice = selectedChoice(question, pending.given)
  const accepted = choice === undefined ? pending : { ...pending, given: withChoice(pending.given, question.id, choice) }

  return moveTo(accepted, pending.page + 1)
}

/**
 * The state after an action: pages stay within the first question and the summary, and the summary sends only a complete round.
 *
 * @param {PendingRound} pending - The state to change.
 * @param {PaneAction} action - What the owner did.
 * @returns {PendingRound} The next state.
 */
export function step(pending: PendingRound, action: PaneAction): PendingRound {
  const question = pending.round.questions[pending.page]
  switch (action) {
    case 'previous-option':
    case 'next-option':
      return question === undefined ? pending : moveSelection(pending, question, action === 'next-option' ? 'next' : 'previous')
    case 'accept':
      return accept(pending, question)
    case 'back':
      return moveTo(pending, Math.max(0, pending.page - 1))
    case 'forward':
      return moveTo(pending, Math.min(summaryPage(pending), pending.page + 1))
    case 'summary':
      return moveTo(pending, summaryPage(pending))
    default: {
      const unreachable: never = action

      return unreachable
    }
  }
}

/**
 * Changes the stored state, and closes the pane once the owner has sent the round.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {(pending: PendingRound) => PendingRound} change - The transition to apply to the round that is open.
 * @returns {Promise<void>} Settles once the state is written and, when sent, the pane is closed.
 */
export async function act($: Host, change: (pending: PendingRound) => PendingRound): Promise<void> {
  const { current } = await update($, pendingRound, state => (state.current === undefined ? state : { current: change(state.current) }))
  if (current?.isSending === true) await $.ui.close({ id: PANE_ID })
}

/** Calls that hold the round in this module instance, from the claim until the round is taken back. */
const inFlight = new Set<string>()

async function isPaneOpen($: Host): Promise<boolean> {
  return (await $.ui.panes()).some(pane => pane.id === PANE_ID)
}

const isAbandoned = (round: PendingRound, hasPane: boolean) => !hasPane && !inFlight.has(round.callId)

/**
 * Stores the round for the call that holds it open, unless another call already holds one.
 *
 * A stored round whose pane is gone and whose call is not waiting in this module instance (a hook that died, or a reload) is abandoned and is taken over. A call that waits keeps its round, with or without a listed pane.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {string} callId - The tool call asking to hold the round.
 * @param {Round} round - The round to page through.
 * @returns {Promise<boolean>} True when this call now holds the round; false when another round is open.
 */
export async function claimRound($: Host, callId: string, round: Round): Promise<boolean> {
  const hasPane = await isPaneOpen($)
  // In flight before the write lands, so no reader between the write and this call's next step sees its round as abandoned.
  inFlight.add(callId)
  let current: PendingRound | undefined
  try {
    ;({ current } = await update($, pendingRound, state => (state.current !== undefined && !isAbandoned(state.current, hasPane) ? state : { current: startPending(round, callId) })))
  } catch (error) {
    inFlight.delete(callId)
    throw error
  }
  const isHeld = current?.callId === callId
  if (!isHeld) inFlight.delete(callId)

  return isHeld
}

/**
 * Takes back the round a call held, with what the owner did on it, leaving a round another call holds alone.
 *
 * The write and the read are one step: a plain read inside a hook that waited on the pane may still show the state from before the wait.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {string} callId - The tool call that held the round.
 * @returns {Promise<PendingRound | undefined>} The round as it stood when it was taken, or undefined when this call no longer held one.
 */
export async function takeRound($: Host, callId: string): Promise<PendingRound | undefined> {
  let taken: PendingRound | undefined
  inFlight.delete(callId)
  await update($, pendingRound, state => {
    taken = state.current?.callId === callId ? state.current : undefined

    return taken === undefined ? state : {}
  })

  return taken
}

/**
 * The round that is waiting on its pane, if any; a stored round that was abandoned is released and counts as none.
 *
 * @param {Host} $ - The hook's engine handle.
 * @returns {Promise<PendingRound | undefined>} The stored round and what was done on it.
 */
export async function openRound($: Host): Promise<PendingRound | undefined> {
  const { current } = await read($, pendingRound)
  if (current === undefined) return undefined
  if (!isAbandoned(current, await isPaneOpen($))) return current
  await takeRound($, current.callId)

  return undefined
}

let isReadyShown = false

/**
 * Tells the owner a round waits on a pane that is not drawn.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {string} text - The line for the toast and the status.
 */
export function announceReady($: Host, text: string): void {
  isReadyShown = true
  $.ui.toast(text)
  $.ui.status(text)
}

/**
 * Clears the status that announced a waiting round.
 *
 * @param {Host} $ - The hook's engine handle.
 * @returns {Promise<void>} Settles once the status is cleared.
 */
export async function clearReady($: Host): Promise<void> {
  isReadyShown = false
  await $.ui.status(undefined)
}

function optionLabel(question: Question, given: readonly Answer[], index: number): string {
  const option = question.options[index]
  const isSelected = option?.id === selectedChoice(question, given)

  return `${isSelected ? '●' : '○'} ${option?.label ?? ''}${option?.id === question.recommended ? ' ★' : ''}`
}

function summaryRow(question: Question, index: number, pending: PendingRound): string {
  const choice = selectedChoice(question, pending.given)
  const label = question.options.find(option => option.id === choice)?.label
  const isGiven = pending.given.some(answer => answer.id === question.id)
  const mark = isGiven ? '✓' : label === undefined ? '✗' : '•'
  const standing = isGiven || label === undefined ? '' : ' (recommended)'
  const unopened = pending.opened.includes(index) ? '' : ' (not opened)'

  return `${mark} ${index + 1}. ${question.title} → ${label ?? 'needs an answer'}${standing}${unopened}`
}

/** Draws the page or the summary the stored round is on. */
function drawRound($: Host, e: Parameters<Hook<'ui.render'>>[1], pending: PendingRound) {
  const { Box, Button, Text } = $.ui.resolve(e)
  const { round, page, given } = pending
  const question = round.questions[page]
  const heading = round.title === undefined ? '' : `${round.title} · `
  const unanswered = acceptedAnswers(round, given)

  if (question === undefined) {
    return (
      <Box flexDirection="column">
        <Text dimColor>{`${heading}Summary`}</Text>
        {round.questions.map((asked, index) => (
          <Text>{summaryRow(asked, index, pending)}</Text>
        ))}
        {!unanswered.isComplete && <Text color="red">{`Cannot send yet: answer ${unanswered.unanswered.join(', ')}`}</Text>}
        <Box>
          <Button key="back" plain hotkey="p" label="back" onPress={() => act($, current => step(current, 'back'))} />
          <Button key="send" plain hotkey="s" dimColor={!unanswered.isComplete} label="send" onPress={() => act($, current => step(current, 'accept'))} />
        </Box>
        <Text dimColor>Enter send · ← back · Esc close</Text>
      </Box>
    )
  }

  return (
    <Box flexDirection="column">
      <Text dimColor>{`${heading}Question ${page + 1} of ${round.questions.length}`}</Text>
      <Text bold>{question.title}</Text>
      {question.options.map((option, index) => (
        <Button
          key={`option-${index}`}
          plain
          hotkey={String(index + 1)}
          label={optionLabel(question, given, index)}
          onPress={() => act($, current => choose(current, index))}
        />
      ))}
      <Box>
        <Button key="back" plain hotkey="p" label="back" onPress={() => act($, current => step(current, 'back'))} />
        <Button key="forward" plain hotkey="n" label="next" onPress={() => act($, current => step(current, 'forward'))} />
        <Button key="accept" plain hotkey="a" label="accept" onPress={() => act($, current => step(current, 'accept'))} />
        <Button key="summary" plain hotkey="g" label="summary" onPress={() => act($, current => step(current, 'summary'))} />
      </Box>
      <Text dimColor>↑/↓ choose · Enter accept · ←/→ page · End summary · Esc close</Text>
    </Box>
  )
}

/**
 * Draws the pane from the stored round and takes its keys.
 *
 * @param {On} on - The hook registrar of the mod.
 */
export function registerPane(on: On): void {
  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const { current } = await read($, pendingRound)
    if (current === undefined) return next(e)
    if (isReadyShown) await clearReady($)

    return drawRound($, e, current)
  })

  on('ui.key', { component: 'Pane', requestId: PANE_ID, key: PANE_KEYS }, ($, e, next) => {
    const action = paneKeyAction(e)
    if (action === undefined) return next(e)
    // The key waits for this hook at most 50 ms, so the write goes on after the key is taken.
    act($, current => step(current, action)).catch(error => $.ui.toast(error instanceof Error ? error.message : String(error)))

    return {}
  })
}
