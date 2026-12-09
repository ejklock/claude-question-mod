import { atom, read, update } from 'claude-code'
import type { ClientKeyEvent, Hook, On } from 'claude-code'

import { acceptedAnswers, selectedChoice } from '../core/round'
import type { Answer, Question, Round } from '../core/round'
import type { PendingRound } from '../types'
import { drawPage, drawSummary } from './draw'
import type { Presses } from './draw'
import { pageRows, summaryRows, withScrollbar, wrapAt } from './scrollbar'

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
 * The state of a round just opened: its first page shown, nothing given, the cursor on that page's start option.
 *
 * @param {Round} round - The round to page through.
 * @param {string} callId - The tool call that holds the round open.
 * @returns {PendingRound} The state to store.
 */
export function startPending(round: Round, callId: string): PendingRound {
  return { callId, round, page: 0, given: [], opened: [0] }
}

const summaryPage = (pending: PendingRound) => pending.round.questions.length

function withChoice(given: readonly Answer[], id: string, choice: string): Answer[] {
  return [...given.filter(answer => answer.id !== id), { id, choice }]
}

const selectedIndex = (question: Question, given: readonly Answer[]) => question.options.findIndex(option => option.id === selectedChoice(question, given))

/** The option the cursor stands on when a page opens: the one chosen or recommended, else the first. */
const startIndex = (question: Question, given: readonly Answer[]) => Math.max(0, selectedIndex(question, given))

/**
 * The option under the cursor on the page of a question.
 *
 * A round stored with no cursor, or one never moved on this page, has the cursor on the page's start option.
 *
 * @param {PendingRound} pending - The stored round.
 * @param {Question} question - The question on the page shown.
 * @returns {number} The option's position on the page.
 */
export function cursorIndex(pending: PendingRound, question: Question): number {
  return pending.cursor ?? startIndex(question, pending.given)
}

/** Shows another page, with the cursor on the option that page opens on. */
function moveTo(pending: PendingRound, page: number): PendingRound {
  const opened = pending.opened.includes(page) ? pending.opened : [...pending.opened, page]
  const question = pending.round.questions[page]
  const moved = { ...pending, page, opened }

  return question === undefined ? moved : { ...moved, cursor: startIndex(question, pending.given) }
}

/**
 * Gives the option at `index` on the page shown and opens the next page, the summary after the last question; the summary and an index past the options change nothing.
 *
 * @param {PendingRound} pending - The state to change.
 * @param {number} index - The option's position on the page.
 * @returns {PendingRound} The state with the option chosen and the next page shown.
 */
export function choose(pending: PendingRound, index: number): PendingRound {
  const question = pending.round.questions[pending.page]
  const option = question?.options[index]
  if (question === undefined || option === undefined) return pending

  return moveTo({ ...pending, given: withChoice(pending.given, question.id, option.id) }, pending.page + 1)
}

/** Moves the cursor one option and stops at the first and the last; nothing is chosen. */
function moveCursor(pending: PendingRound, question: Question, direction: 'previous' | 'next'): PendingRound {
  const current = cursorIndex(pending, question)
  const cursor = direction === 'next' ? Math.min(question.options.length - 1, current + 1) : Math.max(0, current - 1)

  return { ...pending, cursor }
}

function accept(pending: PendingRound, question: Question | undefined): PendingRound {
  if (question === undefined) return acceptedAnswers(pending.round, pending.given).isComplete ? { ...pending, isSending: true } : pending

  return choose(pending, cursorIndex(pending, question))
}

/**
 * The state after an action: pages stay within the first question and the summary, the arrows move the cursor without choosing, Enter picks the option under it and opens the next page, and the summary sends only a complete round.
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
      return question === undefined ? pending : moveCursor(pending, question, action === 'next-option' ? 'next' : 'previous')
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
 * The round a call in this module instance is waiting on, if any.
 *
 * A stored round whose call is not waiting here (a hook that died, or a reload) is not waiting: nobody would receive its answer.
 *
 * @param {Host} $ - The hook's engine handle.
 * @returns {Promise<PendingRound | undefined>} The stored round, or undefined when no call waits on one.
 */
export async function waitingRound($: Host): Promise<PendingRound | undefined> {
  const { current } = await read($, pendingRound)

  return current !== undefined && inFlight.has(current.callId) ? current : undefined
}

const FOCUS_HINT = 'Click here or press ctrl+x tab to answer'

/** The rows the engine last counted in the tree of the page it drew, and which page that was. */
let counted: { page: string; rows: number } | undefined

/** Names the page of a round that is open, so a count made for one page is never used for another. */
const pageKey = (pending: PendingRound) => `${pending.callId}:${pending.page}`

/**
 * The rows the tree of the page shown has: the engine's last count for this page when the person has scrolled it, else an estimate from the text wrapped at the body's width.
 *
 * @param {PendingRound} pending - The stored round.
 * @param {Question | undefined} question - The question on the page, none on the summary.
 * @param {number} bodyColumns - The columns of the pane's body.
 * @returns {number} The rows.
 */
function contentRowsOf(pending: PendingRound, question: Question | undefined, bodyColumns: number): number {
  if (counted?.page === pageKey(pending)) return counted.rows

  return question === undefined ? summaryRows(pending.round) : pageRows(question, wrapAt(bodyColumns))
}

/**
 * Draws the page or the summary the stored round is on.
 *
 * While the person has not given the pane the keyboard, a highlighted first line says how to give it the keys; the line goes once the engine reports the pane focused. A page taller than the body gets a scrollbar at its right edge.
 *
 * @param {Host} $ - The hook's engine handle.
 * @param {Parameters<Hook<'ui.render'>>[1]} e - The render event of the pane, its props saying whether the pane has the keyboard.
 * @param {PendingRound} pending - The stored round.
 * @returns The tree to draw in the pane.
 */
function drawRound($: Host, e: Parameters<Hook<'ui.render'>>[1], pending: PendingRound) {
  const elements = $.ui.resolve(e)
  const { Box, Text } = elements
  const question = pending.round.questions[pending.page]
  const presses: Presses = {
    choose: index => act($, current => choose(current, index)),
    back: () => act($, current => step(current, 'back')),
    next: () => act($, current => step(current, 'accept')),
    send: () => act($, current => step(current, 'accept')),
  }
  const drawing = { elements, pending, presses, cursor: question === undefined ? 0 : cursorIndex(pending, question) }
  const focusHint = e.component !== 'Pane' || e.props.isFocused ? undefined : (
    <Text bold inverse>
      {FOCUS_HINT}
    </Text>
  )

  const page = (
    <Box flexDirection="column">
      {focusHint}
      {question === undefined ? drawSummary(drawing) : drawPage(drawing, question)}
    </Box>
  )
  if (e.component !== 'Pane') return page
  const { scroll, bodyColumns } = e.props

  return withScrollbar(elements, { ...scroll, contentRows: contentRowsOf(pending, question, bodyColumns) }, page)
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

    return drawRound($, e, current)
  })

  // The engine counts the tree's rows when the person moves the window; the next draw sizes the thumb by that count.
  on('ui.scroll', { component: 'Pane', requestId: PANE_ID }, async ($, e, next) => {
    const { current } = await read($, pendingRound)
    if (current !== undefined) counted = { page: pageKey(current), rows: e.contentRows }

    return next(e)
  })

  on('ui.key', { component: 'Pane', requestId: PANE_ID, key: PANE_KEYS }, ($, e, next) => {
    const action = paneKeyAction(e)
    if (action === undefined) return next(e)
    // The key waits for this hook at most 50 ms, so the write goes on after the key is taken.
    act($, current => step(current, action)).catch(error => $.ui.toast(error instanceof Error ? error.message : String(error)))

    return {}
  })
}
