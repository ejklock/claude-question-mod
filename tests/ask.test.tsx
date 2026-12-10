import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { ClientKeyEvent, CommandSpec, On, PaneCloseInput, PaneOpenArgs, RegisteredToolSpec, RenderSurface, UiOpenResult } from 'claude-code'

import { acceptedAnswers, givenAnswers, roundSchema } from '../core/round'
import type { Round } from '../core/round'
import { choose, keyAction, paneKeyAction, startPending, step } from '../hooks/pane'
import type { PaneAction } from '../hooks/pane'
import { thumbPlacement } from '../hooks/scrollbar'
import type { PendingRound } from '../types'

const PLUGIN = 'question-round'
const PANE_ID = 'question-round'
const TOOL = 'mcp__question-round__ask'
const UNAVAILABLE = 'the question pane is unavailable here; ask in prose instead'

const PANE = {
  plugin: PLUGIN,
  surface: 'terminal',
  component: 'Pane',
  requestId: PANE_ID,
  props: {
    title: 'Release plan',
    isFocused: true,
    bodyColumns: 80,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

type Seat = 'drawn' | 'narrow'

const NARROW = { isPlaced: false, reason: 'unasked below 144 columns (62 now)' } as const

type Seen = {
  opens: PaneOpenArgs[]
  closes: PaneCloseInput[]
  toasts: string[]
  statuses: Array<string | undefined>
  tools: RegisteredToolSpec[]
  commands: CommandSpec[]
  dialogs: string[]
}

/** The engine beneath the mod: it places a pane the person asked for, or one at 144 columns and wider, leaves any other open undrawn, and ends a wait when the pane closes. */
type Beneath = Seen & {
  endBy: (kind: 'person' | 'unload') => void
  vanish: () => void
  /** Runs `run` as the person's own command: a pane opened while it runs is one they asked for. */
  asked: <T>(run: () => Promise<T>) => Promise<T>
}

function standIn(on: On, seat: Seat, refusal?: string, surfaces: readonly RenderSurface[] = ['terminal']): Beneath {
  const seen: Seen = { opens: [], closes: [], toasts: [], statuses: [], tools: [], commands: [], dialogs: [] }
  const isBelowFloor = seat === 'narrow'
  let isPlaced = !isBelowFloor
  let isOpen = false
  let isAsked = false
  let end: ((result: UiOpenResult) => void) | undefined

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => {
    seen.tools.push(e)

    return { value: { tool: `mcp__${PLUGIN}__${e.name}` } }
  })
  on('command.register', (_, e) => {
    seen.commands.push(e)

    return { value: { command: e.name } }
  })
  on('session.surfaces', () => ({ value: surfaces }))
  // The window moves where the move asks.
  on('ui.scroll', () => ({}))
  // What the engine prints for a command no hook serves.
  on('command.run', () => ({ text: 'no hook served the command' }))
  on('ui.toast', (_, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.status', (_, e) => {
    seen.statuses.push(e.text)

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: isOpen ? [{ id: PANE_ID, title: 'Release plan', isShown: isPlaced, isFocused: isPlaced, isPlaced }] : [],
  }))
  on('ui.open', (_, e) => {
    seen.opens.push(e)
    if (refusal !== undefined) return { deny: refusal }
    isOpen = true
    if (isBelowFloor && isAsked) isPlaced = true
    if (!isPlaced) return { value: NARROW }
    if (e.wait === undefined) return { value: { isPlaced: true } }

    return new Promise(resolve => {
      end = result => resolve({ value: result })
    })
  })
  on('ui.close', (_, e) => {
    seen.closes.push(e)
    isOpen = false
    isPlaced = !isBelowFloor
    end?.({ isPlaced: true, origin: e.origin, ...(e.value === undefined ? {} : { value: e.value }) })
    end = undefined

    return { value: undefined }
  })
  // The engine's question dialog is refused: a round is answered in the pane only, and a test sees the attempt.
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    seen.dialogs.push(e.questions[0]?.question ?? '')

    return { deny: 'the dialog is not used' }
  })

  return {
    ...seen,
    endBy: kind => {
      isOpen = false
      isPlaced = !isBelowFloor
      end?.({ isPlaced: true, origin: { kind } })
      end = undefined
    },
    // The pane is gone from the engine's list while the call that opened it still waits.
    vanish: () => {
      isOpen = false
    },
    asked: async run => {
      isAsked = true
      try {
        return await run()
      } finally {
        isAsked = false
      }
    },
  }
}

const ROUND = {
  title: 'Release plan',
  questions: [
    { id: 'q1', title: 'Which branch?', options: [{ id: 'a', label: 'Main' }, { id: 'b', label: 'Release' }], recommended: 'b' },
    { id: 'q2', title: 'Which tag?', options: [{ id: 'a', label: 'Latest' }, { id: 'b', label: 'Next' }, { id: 'c', label: 'Beta' }], recommended: 'a' },
  ],
}

const OPEN_ROUND = {
  title: 'Open questions',
  questions: [
    { id: 'q1', title: 'Which branch?', options: [{ id: 'a', label: 'Main' }, { id: 'b', label: 'Release' }], recommended: 'b' },
    { id: 'q2', title: 'Which tag?', options: [{ id: 'a', label: 'Latest' }, { id: 'b', label: 'Next' }] },
  ],
}

const SENT_RECOMMENDED = '{"cancelled":false,"answers":[{"id":"q1","choice":"b"},{"id":"q2","choice":"a"}]}'

/** Calls the tool as the model does; the round may be malformed on purpose, and its own `questions` replace the empty list that types the call. */
const ask = ($: Engine, round: object, id = 'toolu_1') => $.tool.run({ tool: TOOL, tool_use_id: id, questions: [], ...round })

const drawn = ($: Engine) => $.ui.mount(PANE)

type Pane = Awaited<ReturnType<typeof drawn>>

/** The stored round's address, as the mod keeps it. */
const STORED = { plugin: PLUGIN, key: 'pending' } as const

/** Where the store stands for a test: a round a reload left behind, and what the mod has written since. */
type Store = { leave: (round: Round, callId: string) => void; leaveState: (pending: PendingRound) => void; writes: unknown[]; shownLeft: () => number }

/** Stands in the store a reload keeps: reads show the left round, where none is held, until the mod first writes, and every write is noted. */
function reachStore(on: On): Store {
  let left: unknown
  let shown = 0
  const store: Store = { leave: () => undefined, leaveState: () => undefined, writes: [], shownLeft: () => shown }
  store.leaveState = pending => {
    left = { shape: 'pending-1', value: { current: pending } }
  }
  store.leave = (round, callId) => store.leaveState(startPending(round, callId))
  on('state.get', STORED, async (_, e, next) => {
    const result = await next(e)
    if (left === undefined || result.value === undefined) return result
    const held = result.value.value as { value?: { current?: unknown } } | undefined
    if (held?.value?.current !== undefined) return result
    shown += 1

    return { value: { ...result.value, value: left } }
  })
  on('state.set', STORED, (_, e, next) => {
    store.writes.push((e.value as { value: unknown }).value)
    left = undefined

    return next(e)
  })

  return store
}

/** Enter on a page accepts it, and on the summary sends. */
const enter = async (ui: Pane) => ui.press({ key: (await ui.find({ key: 'send' })) === undefined ? 'accept' : 'send' })

const sentText = (result: Awaited<ReturnType<typeof ask>>) => {
  const blocks = 'content' in result && result.content !== undefined ? result.content : []

  return blocks.map(block => (block.type === 'text' ? block.text : '')).join('')
}

const shown = async (ui: Pane) => (await ui.findAll({ type: 'Text' })).map(text => text.text).join('\n')

/** The mounted pane the tests below read: what it drew, as the engine's tree holds it. */
type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] }

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null

/** Every string an element shows, descendants included, joined by a space. */
const textOf = (node: unknown): string => {
  if (typeof node === 'string') return node
  if (!isNode(node)) return ''
  const label = node.type === 'Button' && typeof node.props?.['label'] === 'string' ? [node.props['label']] : []

  return [...label, ...(node.children ?? []).map(textOf)].join(' ')
}

/** The summary's row Boxes, each as the one line it reads. */
const summaryRows = async (ui: Pane) =>
  (await ui.findAll({ type: 'Box' })).filter(box => box.key?.startsWith('summary-') === true).map(box => textOf(box))

const optionLabels = async (ui: Pane) => (await ui.findAll({ type: 'Button' })).filter(button => button.key?.startsWith('option-')).map(button => button.text)

/** Presses the Next button `times` over: each page accepts its option and moves on, and the last page reaches the summary. */
async function next(ui: Pane, times = 1) {
  for (let press = 0; press < times; press += 1) await ui.press({ key: 'accept' })
}

/** Loads the mod in a session on the terminal, with the engine's seat for panes given. */
async function session(on: On, $: Engine, seat: Seat, refusal?: string, surfaces?: readonly RenderSurface[]) {
  const beneath = standIn(on, seat, refusal, surfaces)
  const clock = mock.clock(on)
  const store = reachStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  return { beneath, clock, store }
}

test('an invalid round returns an error naming the field and opens no pane', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const two = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]
  const bad: Array<[string, object, string]> = [
    ['one option', { questions: [{ id: 'q1', title: 'T', options: [{ id: 'a', label: 'A' }] }] }, 'questions[0].options'],
    [
      'seven options',
      { questions: [{ id: 'q1', title: 'T', options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(id => ({ id, label: id })) }] },
      'questions[0].options',
    ],
    ['no questions', { questions: [] }, 'questions'],
    [
      'duplicate question id',
      {
        questions: [
          { id: 'q1', title: 'T', options: two },
          { id: 'q1', title: 'U', options: two },
        ],
      },
      'questions[1].id',
    ],
    ['duplicate option id', { questions: [{ id: 'q1', title: 'T', options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }] }, 'questions[0].options[1].id'],
    ['recommended naming no option', { questions: [{ id: 'q1', title: 'T', options: two, recommended: 'z' }] }, 'questions[0].recommended'],
    ['missing title', { questions: [{ id: 'q1', options: two }] }, 'questions[0].title'],
  ]

  for (const [name, round, field] of bad) {
    const result = await ask($, round)
    await clock.settle()

    expect(result.deny, name).toContain(field)
  }
  expect(beneath.opens).toHaveLength(0)
})

test('a round of two questions returns the options pressed in the pane as JSON text', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()

  expect(beneath.opens).toHaveLength(2)
  expect(beneath.opens[0]).toMatchObject({ id: PANE_ID, title: 'Release plan' })
  expect(beneath.opens[0]?.wait).toBeUndefined()
  expect(beneath.opens[1]).toMatchObject({ id: PANE_ID, title: 'Release plan', wait: true })
  const ui = await drawn($)
  await ui.press({ key: 'option-1' })
  await ui.press({ key: 'option-0' })
  await ui.press({ key: 'send' })

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('ids that look like numbers or carry spaces come back verbatim', async ($, on) => {
  const { clock } = await session(on, $, 'drawn')
  const answer = ask($, {
    questions: [
      { id: '1', title: 'First', options: [{ id: '01', label: 'Zero one' }, { id: '2', label: 'Two' }] },
      { id: 'a b', title: 'Second', options: [{ id: 'x y', label: 'X Y' }, { id: ' z ', label: 'Z' }] },
    ],
  })
  await clock.settle()
  const ui = await drawn($)
  await ui.press({ key: 'option-1' })
  await ui.press({ key: 'option-0' })
  await ui.press({ key: 'send' })

  expect(sentText(await answer)).toBe('{"cancelled":false,"answers":[{"id":"1","choice":"2"},{"id":"a b","choice":"x y"}]}')
  await ui.unmount()
})

test('paging back from the first page stays on it, and next from the last page reaches the summary', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'back' })
  expect(await shown(ui)).toMatch(/question 1 of 2/i)
  await next(ui)
  expect(await shown(ui)).toMatch(/question 2 of 2/i)
  await next(ui)
  expect(await shown(ui)).toMatch(/review your answers/i)
  await ui.press({ key: 'back' })
  expect(await shown(ui)).toMatch(/question 2 of 2/i)
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('each page shows its question and options with the recommendation preselected and named in words', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await drawn($)

  expect(await shown(ui)).toContain('Which branch?')
  const first = await optionLabels(ui)
  expect(first).toHaveLength(2)
  expect(first[0]).toContain('Main')
  expect(first[0]).toContain('○')
  expect(first[1]).toContain('Release')
  expect(first[1]).toContain('●')
  expect(await textsShowing(ui, 'recommended')).toHaveLength(1)
  expect(await shown(ui)).not.toContain('★')

  await ui.press({ key: 'accept' })
  expect(await shown(ui)).toContain('Which tag?')
  const second = await optionLabels(ui)
  expect(second.some(label => label.includes('●'))).toBe(false)
  expect(await textsShowing(ui, 'recommended')).toHaveLength(0)

  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('Enter on every page and on the summary sends each recommended option', async ($, on) => {
  const { clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  await enter(ui)
  await enter(ui)
  expect(await shown(ui)).toMatch(/review your answers/i)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('the summary lists every answer and marks pages never opened, and sending counts their recommendation', async ($, on) => {
  const { clock, store } = await session(on, $, 'drawn')
  store.leaveState(step(startPending(ROUND, 'toolu_1'), 'summary'))
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  const [branch, tag] = await summaryRows(ui)
  expect(branch).toContain('Which branch?')
  expect(branch).toContain('Release')
  expect(tag).toContain('Which tag?')
  expect(tag).toContain('Latest')
  expect(tag).toMatch(/not opened/)
  expect(branch).not.toMatch(/not opened/)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('a page shown but not accepted stays marked as a standing recommendation on the summary', async ($, on) => {
  const { store } = await session(on, $, 'drawn')
  store.leaveState(step(step(startPending(ROUND, 'toolu_1'), 'accept'), 'forward'))
  const ui = await drawn($)

  const [branch, tag] = await summaryRows(ui)
  expect(branch).toMatch(/Which branch\?.*Release/)
  expect(branch).not.toContain('recommended')
  expect(tag).toMatch(/Which tag\?.*Latest.*\(recommended\)/)
  expect(`${branch} ${tag}`).not.toMatch(/not opened/)
  await ui.unmount()
})

test('closing the pane before sending returns the answers given so far, and not a recommendation that merely stood', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'accept' })
  beneath.endBy('person')

  expect(sentText(await answer)).toBe('{"cancelled":true,"answers":[{"id":"q1","choice":"b"}]}')
  await ui.unmount()
})

test('a choice made on a page reached without accepting the one before counts as given when the pane is closed on it', async ($, on) => {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  store.leaveState(step(startPending(ROUND, 'toolu_1'), 'forward'))
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'option-1' })
  beneath.endBy('person')

  expect(sentText(await answer)).toBe('{"cancelled":true,"answers":[{"id":"q2","choice":"b"}]}')
  await ui.unmount()
})

test('closing the pane at once returns a cancelled round with no answers', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  beneath.endBy('person')

  expect(sentText(await answer)).toBe('{"cancelled":true,"answers":[]}')
})

test('a pane the engine unloads ends the wait with the answers given so far', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'accept' })
  beneath.endBy('unload')

  expect(sentText(await answer)).toBe('{"cancelled":true,"answers":[{"id":"q1","choice":"b"}]}')
  await ui.unmount()
})

test('a second round while one is open is refused and leaves the first untouched', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const first = ask($, ROUND, 'toolu_1')
  await clock.settle()
  const ui = await drawn($)
  await ui.press({ key: 'accept' })

  const second = await ask($, ROUND, 'toolu_2')
  await clock.settle()

  expect(second.deny).toMatch(/already open/)
  expect(beneath.opens).toHaveLength(2)
  expect(beneath.closes).toHaveLength(0)
  expect(await shown(ui)).toContain('Which tag?')
  beneath.endBy('person')
  expect(sentText(await first)).toBe('{"cancelled":true,"answers":[{"id":"q1","choice":"b"}]}')
  await ui.unmount()
})

test('a new round opens once the previous one has ended', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const first = ask($, ROUND, 'toolu_1')
  await clock.settle()
  beneath.endBy('person')
  await first

  const second = ask($, ROUND, 'toolu_2')
  await clock.settle()
  beneath.endBy('person')

  expect(sentText(await second)).toBe('{"cancelled":true,"answers":[]}')
  expect(beneath.opens).toHaveLength(4)
})

test('the tool is registered with the core schema and a description that states the contract', async ($, on) => {
  const { beneath } = await session(on, $, 'drawn')
  const tool = beneath.tools.find(spec => spec.name === 'ask')

  expect(beneath.tools.filter(spec => spec.name === 'ask')).toHaveLength(1)
  expect(tool?.isDeferred).toBe(false)
  expect(tool?.inputSchema).toEqual(roundSchema)
  const description = tool?.description ?? ''
  expect(description.length).toBeLessThanOrEqual(1500)
  for (const word of ['id', '2 to 6', 'recommended', 'cancelled', 'answers', 'choice']) expect(description).toContain(word)
  expect(description).toContain('/question')
  expect(description).not.toMatch(/dialog/i)
})

test('the arrow keys and Enter stand for the page actions and no other key does', () => {
  expect(keyAction('up')).toBe('previous-option')
  expect(keyAction('down')).toBe('next-option')
  expect(keyAction('left')).toBe('back')
  expect(keyAction('right')).toBe('forward')
  expect(keyAction('return')).toBe('accept')
  expect(keyAction('end')).toBe('summary')
  for (const key of ['x', 'tab', 'space', '1', 'escape']) expect(keyAction(key), key).toBeUndefined()
})

test('paging forward from the summary and back from the first page stays in range', () => {
  const round: Round = { questions: [{ id: 'q1', title: 'Pick', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }] }
  let pending = startPending(round, 'toolu_1')

  pending = step(pending, 'back')
  expect(pending.page).toBe(0)
  pending = step(pending, 'forward')
  expect(pending.page).toBe(1)
  pending = step(pending, 'forward')
  expect(pending.page).toBe(1)
  pending = step(pending, 'summary')
  expect(pending.page).toBe(1)
  pending = step(pending, 'back')
  expect(pending.page).toBe(0)
})

const KEYED_ROUND: Round = {
  questions: [
    { id: 'q1', title: 'Which branch?', options: [{ id: 'a', label: 'Main' }, { id: 'b', label: 'Release' }, { id: 'c', label: 'Hotfix' }], recommended: 'a' },
    { id: 'q2', title: 'Which tag?', options: [{ id: 'a', label: 'Latest' }, { id: 'b', label: 'Next' }], recommended: 'b' },
  ],
}

const aloneRound = (options: string[], recommended?: string): Round => ({
  questions: [{ id: 'q1', title: 'Pick', options: options.map(id => ({ id, label: id })), ...(recommended === undefined ? {} : { recommended }) }],
})

/** The state after the person presses the keys in order, each read as the pane reads it. */
const pressed = (round: Round, keys: ClientKeyEvent[]) =>
  keys.reduce((pending, event) => {
    const action = paneKeyAction(event)

    return action === undefined ? pending : step(pending, action)
  }, startPending(round, 'toolu_1'))

/** What the summary would send for the state: the answers of a complete round, nothing otherwise. */
const sendable = (pending: ReturnType<typeof startPending>) => {
  const accepted = acceptedAnswers(pending.round, pending.given)

  return accepted.isComplete ? accepted.answers : undefined
}

test('each key the pane takes maps to its action, and Enter is accept on a page and on the summary', () => {
  const expected: Array<[string, PaneAction]> = [
    ['return', 'accept'],
    ['down', 'next-option'],
    ['up', 'previous-option'],
    ['right', 'forward'],
    ['left', 'back'],
    ['end', 'summary'],
  ]

  for (const [key, action] of expected) expect(paneKeyAction({ key }), key).toBe(action)
})

test('a key held with ctrl, meta or shift, or a key outside the pane set, maps to no action', () => {
  for (const key of ['return', 'down', 'up', 'right', 'left', 'end']) {
    expect(paneKeyAction({ key, ctrl: true }), `ctrl ${key}`).toBeUndefined()
    expect(paneKeyAction({ key, meta: true }), `meta ${key}`).toBeUndefined()
    expect(paneKeyAction({ key, shift: true }), `shift ${key}`).toBeUndefined()
  }
  for (const key of ['x', 'tab', 'space', 'escape', '1']) expect(paneKeyAction({ key }), key).toBeUndefined()
})

test('Enter on each page then Enter on the summary sends every recommendation', () => {
  const afterPages = pressed(ROUND, [{ key: 'return' }, { key: 'return' }])

  expect(afterPages.page).toBe(2)
  expect(afterPages.isSending).toBeUndefined()
  const sent = pressed(ROUND, [{ key: 'return' }, { key: 'return' }, { key: 'return' }])
  expect(sent.isSending).toBe(true)
  expect(sendable(sent)).toEqual([{ id: 'q1', choice: 'b' }, { id: 'q2', choice: 'a' }])
})

test('the down arrow then Enter on the first page sends the next option', () => {
  const sent = pressed(KEYED_ROUND, [{ key: 'down' }, { key: 'return' }, { key: 'return' }, { key: 'return' }])

  expect(sent.isSending).toBe(true)
  expect(sendable(sent)).toEqual([{ id: 'q1', choice: 'b' }, { id: 'q2', choice: 'b' }])
})

test('the right arrow stops at the summary and the left arrow at the first page', () => {
  const pages = (keys: string[]) => pressed(ROUND, keys.map(key => ({ key }))).page

  expect(pages(['left', 'left'])).toBe(0)
  expect(pages(['right', 'right', 'right', 'right'])).toBe(2)
  expect(pages(['right', 'right', 'right', 'left'])).toBe(1)
})

const keysOf = (...names: string[]): ClientKeyEvent[] => names.map(key => ({ key }))

const THREE_OPTIONS = aloneRound(['a', 'b', 'c'])
const THREE_OPTIONS_RECOMMENDED = aloneRound(['a', 'b', 'c'], 'b')

/** Two questions of three options each: the first with no recommendation, the second recommending `b`. */
const TWO_PAGES: Round = {
  questions: [
    { id: 'q1', title: 'Which branch?', options: [{ id: 'a', label: 'Main' }, { id: 'b', label: 'Release' }, { id: 'c', label: 'Hotfix' }] },
    { id: 'q2', title: 'Which tag?', options: [{ id: 'a', label: 'Latest' }, { id: 'b', label: 'Next' }, { id: 'c', label: 'Beta' }], recommended: 'b' },
  ],
}

/** What the keys leave of the round: the page shown and the answers the owner gave. */
const afterKeys = (round: Round, keys: string[]) => {
  const pending = pressed(round, keysOf(...keys))

  return { page: pending.page, given: givenAnswers(pending.round, pending.given) }
}

test('the up and down arrows choose nothing, so a round with no recommendation stays unsendable', () => {
  const moved = pressed(THREE_OPTIONS, keysOf('down', 'down', 'up', 'up', 'up'))

  expect(moved.given).toEqual([])
  expect(sendable(moved)).toBeUndefined()
  expect(pressed(THREE_OPTIONS_RECOMMENDED, keysOf('down', 'up', 'up')).given).toEqual([])
})

test('Enter picks the option under the cursor and opens the next page, with and without a recommendation', () => {
  expect(afterKeys(TWO_PAGES, ['return'])).toEqual({ page: 1, given: [{ id: 'q1', choice: 'a' }] })
  expect(afterKeys(TWO_PAGES, ['down', 'down', 'return'])).toEqual({ page: 1, given: [{ id: 'q1', choice: 'c' }] })
  expect(afterKeys(TWO_PAGES, ['return', 'return'])).toEqual({ page: 2, given: [{ id: 'q1', choice: 'a' }, { id: 'q2', choice: 'b' }] })
  expect(afterKeys(TWO_PAGES, ['return', 'down', 'return'])).toEqual({ page: 2, given: [{ id: 'q1', choice: 'a' }, { id: 'q2', choice: 'c' }] })
})

test('the right arrow and End move on without choosing', () => {
  expect(afterKeys(TWO_PAGES, ['right'])).toEqual({ page: 1, given: [] })
  expect(afterKeys(TWO_PAGES, ['right', 'right'])).toEqual({ page: 2, given: [] })
  expect(afterKeys(TWO_PAGES, ['end'])).toEqual({ page: 2, given: [] })
})

test('pressing an option gives it and opens the next page, the summary after the last question, and an index past the options changes nothing', () => {
  const start = startPending(TWO_PAGES, 'toolu_1')
  const first = choose(start, 2)

  expect(first.page).toBe(1)
  expect(givenAnswers(first.round, first.given)).toEqual([{ id: 'q1', choice: 'c' }])
  const last = choose(first, 0)
  expect(last.page).toBe(2)
  expect(givenAnswers(last.round, last.given)).toEqual([{ id: 'q1', choice: 'c' }, { id: 'q2', choice: 'a' }])
  expect(choose(start, 3)).toEqual(start)
  expect(choose(last, 0)).toEqual(last)
})

test('Enter on the summary of a round with a blank question does not send, and sends once every question is answered', () => {
  expect(pressed(OPEN_ROUND, keysOf('return', 'right', 'return')).isSending).toBeUndefined()
  expect(pressed(OPEN_ROUND, keysOf('end', 'return')).isSending).toBeUndefined()
  expect(pressed(OPEN_ROUND, keysOf('return', 'return', 'return')).isSending).toBe(true)
})

/** Draws the round as a reload leaves it, and reads the option the spine stands on and the options marked chosen, by position. */
async function pageStanding($: Engine, on: On, left: PendingRound) {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  store.leaveState(left)
  const answer = ask($, left.round)
  await clock.settle()
  const ui = await drawnAt($, 120)
  const spine = (await spinesOf(ui)).findIndex(([text]) => text === '▌')
  const marks = (await buttonLabelsOf(ui)).flatMap((label, index) => (label.startsWith('●') ? [index] : []))
  beneath.endBy('person')
  await answer
  await ui.unmount()

  return { spine, marks }
}

/** A round stored by the code that kept no cursor: the page's own start option stands for it. */
const STORED_WITHOUT_CURSOR: PendingRound = { callId: 'toolu_1', round: THREE_OPTIONS_RECOMMENDED, page: 0, given: [], opened: [0] }

const cursorCases: Array<{ name: string; left: () => PendingRound; spine: number; marks: number[] }> = [
  { name: 'a page with no recommendation opens with the spine on the first option and no option chosen', left: () => startPending(THREE_OPTIONS, 'toolu_1'), spine: 0, marks: [] },
  { name: 'down on a page with no recommendation moves the spine and still chooses no option', left: () => pressed(THREE_OPTIONS, keysOf('down')), spine: 1, marks: [] },
  { name: 'down at the last option leaves the spine where it was', left: () => pressed(THREE_OPTIONS, keysOf('down', 'down', 'down', 'down')), spine: 2, marks: [] },
  { name: 'up at the first option leaves the spine where it was', left: () => pressed(THREE_OPTIONS, keysOf('up', 'up')), spine: 0, marks: [] },
  { name: 'a page with a recommendation opens with the spine and the chosen mark on it', left: () => startPending(THREE_OPTIONS_RECOMMENDED, 'toolu_1'), spine: 1, marks: [1] },
  { name: 'down on a page with a recommendation moves the spine while the chosen mark stays on the recommendation', left: () => pressed(THREE_OPTIONS_RECOMMENDED, keysOf('down')), spine: 2, marks: [1] },
  { name: 'up past the recommendation moves the spine to the first option while the chosen mark stays', left: () => pressed(THREE_OPTIONS_RECOMMENDED, keysOf('up', 'up')), spine: 0, marks: [1] },
  { name: 'reopening an answered question puts the spine on the option chosen', left: () => pressed(TWO_PAGES, keysOf('down', 'down', 'return', 'left')), spine: 2, marks: [2] },
  { name: 'reopening a recommended question answered with another option puts the spine on that option', left: () => pressed(TWO_PAGES, keysOf('return', 'up', 'return', 'left')), spine: 0, marks: [0] },
  { name: 'going back from a summary reached with the right arrow puts the spine on the recommendation of the last question', left: () => pressed(TWO_PAGES, keysOf('right', 'right', 'left')), spine: 1, marks: [1] },
  { name: 'a stored round with no cursor draws the spine on the page start option', left: () => STORED_WITHOUT_CURSOR, spine: 1, marks: [1] },
  { name: 'a stored round with no cursor moves from the page start option and chooses nothing', left: () => step(STORED_WITHOUT_CURSOR, 'next-option'), spine: 2, marks: [1] },
]

for (const { name, left, spine, marks } of cursorCases) {
  test(name, async ($, on) => {
    expect(await pageStanding($, on, left())).toEqual({ spine, marks })
  })
}

test('pressing an option button picks it and opens the next page, and on the last question the summary, which then sends both answers', async ($, on) => {
  const { clock } = await session(on, $, 'drawn')
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await drawnAt($, 80)

  await ui.press({ key: 'option-0' })
  expect(await shown(ui)).toContain('Which tag?')
  expect(await shown(ui)).toContain('Answered 1 / 2')
  await ui.press({ key: 'option-1' })
  expect(await shown(ui)).toMatch(/review your answers/i)
  const [branch, tag] = await summaryRows(ui)
  expect(branch).toContain('Main')
  expect(tag).toContain('Next')
  await ui.press({ key: 'send' })

  expect(sentText(await answer)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"a"},{"id":"q2","choice":"b"}]}')
  await ui.unmount()
})

test('Next picks the option under the cursor, not the recommendation, as Enter does', async ($, on) => {
  const { clock, store } = await session(on, $, 'drawn')
  store.leaveState(pressed(OPEN_ROUND, keysOf('up')))
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await drawnAt($, 80)

  await next(ui, 2)
  const [branch, tag] = await summaryRows(ui)
  expect(branch).toContain('Main')
  expect(tag).toContain('Latest')
  await ui.press({ key: 'send' })

  expect(sentText(await answer)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"a"},{"id":"q2","choice":"a"}]}')
  await ui.unmount()
})

for (const left of [['return', 'right'], ['end']]) {
  test(`a last question left blank with ${left.at(-1)} shows as not answered and refuses Send until a digit picks it, then sends every answer in order`, async ($, on) => {
    const { beneath, clock, store } = await session(on, $, 'drawn')
    store.leaveState(pressed(OPEN_ROUND, keysOf(...left)))
    const answer = ask($, OPEN_ROUND)
    await clock.settle()
    const ui = await drawnAt($, 80)

    expect(await shown(ui)).toContain('— not answered')
    expect(await shown(ui)).toContain('Cannot send yet')
    await ui.press({ key: 'send' })
    expect(beneath.closes).toHaveLength(0)
    expect(await shown(ui)).toMatch(/review your answers/i)
    await ui.press({ key: 'back' })
    expect(await shown(ui)).toContain('Question 2 of 2')
    await ui.press({ key: 'option-1' })
    expect(await shown(ui)).not.toContain('— not answered')
    await ui.press({ key: 'send' })

    expect(sentText(await answer)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"b"},{"id":"q2","choice":"b"}]}')
    await ui.unmount()
  })
}

test('a stored round that no call waits on does not block a new ask', async ($, on) => {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  store.leave(ROUND, 'toolu_dead')

  const answer = ask($, ROUND, 'toolu_new')
  await clock.settle()
  expect(beneath.opens).toHaveLength(2)
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  expect(store.shownLeft()).toBeGreaterThan(0)
  await ui.unmount()
})

test('a second ask while the first is still opening its pane is refused as already open', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const first = ask($, ROUND, 'toolu_1')
  const second = ask($, ROUND, 'toolu_2')
  await clock.settle()

  expect((await second).deny).toMatch(/already open/)
  expect(beneath.opens).toHaveLength(2)
  beneath.endBy('person')
  await first
})

test('a second ask is refused as already open while the first waits with its pane off the engine list', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const first = ask($, ROUND, 'toolu_1')
  await clock.settle()
  beneath.vanish()

  const second = ask($, ROUND, 'toolu_2')
  await clock.settle()

  expect(beneath.opens).toHaveLength(2)
  expect((await second).deny).toMatch(/already open/)
  beneath.endBy('person')
  expect(sentText(await first)).toBe('{"cancelled":true,"answers":[]}')
})

test('an answer given before the pane drops off the list still reaches the model', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND, 'toolu_1')
  await clock.settle()
  const ui = await drawn($)
  await enter(ui)
  beneath.vanish()

  beneath.endBy('person')
  expect(sentText(await answer)).toBe('{"cancelled":true,"answers":[{"id":"q1","choice":"b"}]}')
  await ui.unmount()
})

test('a refused ask leaves nothing marked as waiting, so a later stored round of that call is taken over', async ($, on) => {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  const first = ask($, ROUND, 'toolu_1')
  await clock.settle()
  expect((await ask($, ROUND, 'toolu_2')).deny).toMatch(/already open/)
  beneath.endBy('person')
  await first
  store.leave(ROUND, 'toolu_2')

  const answer = ask($, ROUND, 'toolu_3')
  await clock.settle()
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  expect(store.shownLeft()).toBeGreaterThan(0)
  await ui.unmount()
})

for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
  test(`with only the ${surface} surface attached the tool returns the unavailable error and opens no pane`, async ($, on) => {
    const { beneath, clock } = await session(on, $, 'drawn', undefined, [surface])
    const result = await ask($, ROUND)
    await clock.settle()

    expect(result.deny).toBe(UNAVAILABLE)
    expect(beneath.opens).toHaveLength(0)
  })
}

test('with the terminal and another surface attached the round opens as before', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn', undefined, ['desktop', 'terminal'])
  const answer = ask($, ROUND)
  await clock.settle()
  expect(beneath.opens).toHaveLength(2)
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('a hook that fails is reported with its own words and not as unavailable, and leaves no round open', async ($, on) => {
  const { clock } = await session(on, $, 'drawn', 'boom')

  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toContain('boom')
  expect(result.deny).not.toMatch(/unavailable/)
  const again = await ask($, ROUND, 'toolu_2')
  expect(again.deny).toContain('boom')
  expect(again.deny).not.toMatch(/already open/)
})

const QUESTION_COMMAND = 'question'
const NO_ROUND_WAITING = 'no question round is waiting'
const POLL_MS = 250

/** Types `/question` as the person does: the command runs through the hooks, and a pane it opens is one they asked for. */
const typeQuestion = ($: Engine, beneath: Beneath) => beneath.asked(() => $.command.run({ command: QUESTION_COMMAND, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 62 } }))

/** Whether the promise has settled, read without waiting on it. */
function watch(call: Promise<unknown>) {
  const state = { isEnded: false }
  call.then(
    () => {
      state.isEnded = true
    },
    () => {
      state.isEnded = true
    },
  )

  return state
}

test('below the floor the pane stays open undrawn, a status line names the command, no dialog is asked, and the call still waits a minute on', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const answer = ask($, ROUND)
  const call = watch(answer)

  await clock.settle()
  await clock.advance(60_000)

  expect(beneath.opens).toHaveLength(1)
  expect(beneath.opens[0]?.wait).toBeUndefined()
  expect(beneath.closes).toEqual([])
  expect(beneath.dialogs).toEqual([])
  expect(beneath.statuses.at(-1)).toContain(`/${QUESTION_COMMAND}`)
  expect(call.isEnded).toBe(false)
  await typeQuestion($, beneath)
  await clock.advance(POLL_MS)
  beneath.endBy('person')
  expect(sentText(await answer)).toBe('{"cancelled":true,"answers":[]}')
})

test('a wait that ends below the floor returns a cancelled round with no answers, clears the status line and closes the pane', async ($, on) => {
  const beneath = standIn(on, 'narrow')
  reachStore(on)
  // The engine rejects a sleep when the turn's signal aborts; the test kit has no way to abort a call, so the sleep is refused instead.
  on('clock.sleep', () => ({ deny: 'the turn was aborted' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const result = await ask($, ROUND)

  expect(sentText(result)).toBe('{"cancelled":true,"answers":[]}')
  expect(beneath.statuses.at(-1)).toBeUndefined()
  expect(beneath.statuses.some(status => status !== undefined)).toBe(true)
  expect(beneath.closes).toHaveLength(1)
  expect(beneath.closes[0]).toMatchObject({ id: PANE_ID })
  expect(beneath.dialogs).toEqual([])
  expect((await ask($, ROUND, 'toolu_2')).deny).toBeUndefined()
})

test('a pane drawn at once sets no status line and opens no dialog', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  expect(beneath.statuses).toEqual([])
  expect(beneath.dialogs).toEqual([])
  await ui.unmount()
})

test('the question command opens the waiting round at its title and rows, and the options pressed and sent come back as JSON text, the status line cleared', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const answer = ask($, ROUND)
  await clock.settle()

  await typeQuestion($, beneath)
  await clock.advance(POLL_MS)

  expect(beneath.opens).toHaveLength(3)
  expect(beneath.opens[1]).toMatchObject({ id: PANE_ID, title: 'Release plan', focus: true, closeOnEscape: true, columns: 120, rows: beneath.opens[0]?.rows })
  expect(beneath.opens[1]?.wait).toBeUndefined()
  expect(beneath.opens[2]).toMatchObject({ id: PANE_ID, title: 'Release plan', wait: true })
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  expect(beneath.statuses.at(-1)).toBeUndefined()
  expect(beneath.dialogs).toEqual([])
  await ui.unmount()
})

test('closing the pane opened by the question command returns a cancelled round with the answers given', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const answer = ask($, ROUND)
  await clock.settle()
  await typeQuestion($, beneath)
  await clock.advance(POLL_MS)
  const ui = await drawn($)
  await enter(ui)

  beneath.endBy('person')

  expect(sentText(await answer)).toBe('{"cancelled":true,"answers":[{"id":"q1","choice":"b"}]}')
  expect(beneath.statuses.at(-1)).toBeUndefined()
  await ui.unmount()
})

test('the question command is registered at session start to run while the turn is held', async ($, on) => {
  const { beneath } = await session(on, $, 'drawn')

  const command = beneath.commands.find(each => each.name === QUESTION_COMMAND)

  expect(command).toMatchObject({ name: QUESTION_COMMAND, immediate: true })
  expect(command?.description).toBeTruthy()
})

test('the question command run again while the pane is placed fails nothing and leaves the round answerable', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const answer = ask($, ROUND)
  await clock.settle()
  await typeQuestion($, beneath)
  await clock.advance(POLL_MS)

  const again = await typeQuestion($, beneath)
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)

  expect(again.text).toBeTruthy()
  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('the question command with no round waiting says so and opens no pane', async ($, on) => {
  const { beneath } = await session(on, $, 'narrow')

  const result = await typeQuestion($, beneath)

  expect(result.text).toContain(NO_ROUND_WAITING)
  expect(beneath.opens).toEqual([])
})

test('the question command after a round was sent, or closed unsent, says so and opens no pane', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const sent = ask($, ROUND, 'toolu_1')
  await clock.settle()
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)
  await sent
  await ui.unmount()
  const afterSent = await typeQuestion($, beneath)
  const closed = ask($, ROUND, 'toolu_2')
  await clock.settle()
  beneath.endBy('person')
  await closed
  const opened = beneath.opens.length

  const afterClosed = await typeQuestion($, beneath)

  expect(afterSent.text).toContain(NO_ROUND_WAITING)
  expect(afterClosed.text).toContain(NO_ROUND_WAITING)
  expect(beneath.opens).toHaveLength(opened)
})

const LONG = 300

const longText = (mark: string) => `${mark}${'x'.repeat(LONG - mark.length)}`
const LONG_OPTIONS = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, label: id === 'b' ? `${longText(`b-${id}`)}\nsecond line` : longText(`option-${id}`) }))

/** Two questions with a title, question titles and option labels of 300 characters each; the first holds six options, one of them with a line break. */
const LONG_ROUND: Round = {
  title: longText('round'),
  questions: [
    { id: 'q1', title: longText('first'), options: LONG_OPTIONS, recommended: 'd' },
    { id: 'q2', title: longText('second'), options: [{ id: 'a', label: longText('yes') }, { id: 'b', label: longText('no') }], recommended: 'a' },
  ],
}

test('the pane draws each option of a long round whole and the summary cuts each title but draws each answer whole', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, LONG_ROUND)
  await clock.settle()
  const ui = await drawn($)

  const labels = await optionLabels(ui)
  expect(labels).toHaveLength(6)
  for (const [index, option] of LONG_OPTIONS.entries()) {
    expect(labels[index]).toContain(option.label)
  }
  expect(await shown(ui)).toContain(longText('first'))
  await next(ui, 2)
  const summary = await shown(ui)
  expect(summary).toContain(longText('round'))
  const [first, second] = await summaryRows(ui)
  expect(first).toContain(longText('option-d'))
  expect(second).toContain(longText('yes'))
  expect(first).toMatch(/^first\w*… /)
  expect(first).not.toContain(longText('first'))
  expect(second).not.toContain(longText('second'))
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the tool answers with the JSON text as its result, the only shape the engine accepts for a plugin tool', async ($, on) => {
  const { clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)

  const result = await answer

  expect('result' in result ? result.result : undefined).toBe(SENT_RECOMMENDED)
  expect(sentText(result)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('a summary title is cut at 24 columns without splitting a wide character, never over, and a title that fits is left whole', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const variants: Array<[string, string]> = [
    [`x${'漢'.repeat(100)}`, `x${'漢'.repeat(11)}…`],
    [`xx${'漢'.repeat(100)}`, `xx${'漢'.repeat(10)}…`],
    ['漢'.repeat(12), '漢'.repeat(12)],
    [`${'漢'.repeat(11)}x`, `${'漢'.repeat(11)}x`],
    ['z'.repeat(24), 'z'.repeat(24)],
    ['z'.repeat(25), `${'z'.repeat(23)}…`],
    ['🚀'.repeat(30), `${'🚀'.repeat(11)}…`],
    [`x${'❤️'.repeat(100)}`, `x${'❤️'.repeat(11)}…`],
    ['❤️'.repeat(100), `${'❤️'.repeat(11)}…`],
  ]

  for (const [index, [title, expected]] of variants.entries()) {
    const answer = ask($, { questions: [{ id: 'q1', title, options: [{ id: 'a', label: 'Main' }, { id: 'b', label: 'Release' }], recommended: 'b' }] }, `toolu_${index}`)
    await clock.settle()
    const ui = await drawn($)
    await next(ui)
    const [row] = await summaryRows(ui)

    expect(row?.startsWith(`${expected} `), title).toBe(true)
    beneath.endBy('person')
    await answer
    await ui.unmount()
  }
})

const FOCUS_LINE = 'Click here or press ctrl+x tab to answer'

/** Draws the pane as the engine does while the person has, or has not, given it the keyboard. */
const drawnWithKeys = ($: Engine, isFocused: boolean) => $.ui.mount({ ...PANE, props: { ...PANE.props, isFocused } })

/** The row Boxes of the pane that hold nothing but buttons. */
const buttonRows = async (ui: Pane) =>
  (await ui.findAll({ type: 'Box' })).filter(
    box => box.children.length > 1 && box.children.every(child => typeof child === 'object' && child !== null && 'type' in child && child.type === 'Button'),
  )

/** Whether a Text is drawn standing out: inverse, or bold with a colour. */
const isHighlighted = (props: Record<string, unknown>) => props['inverse'] === true || (props['bold'] === true && typeof props['color'] === 'string')

const firstText = async (ui: Pane) => (await ui.findAll({ type: 'Text' }))[0]

test('a page drawn while the pane lacks the keyboard starts with the line that says how to give it the keys, highlighted', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawnWithKeys($, false)

  const first = await firstText(ui)
  expect(first?.text).toBe(FOCUS_LINE)
  expect(isHighlighted(first?.props ?? {})).toBe(true)
  expect((await ui.findAll({ type: 'Text' }))[1]?.text).toBe('Release plan')
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('a page drawn while the pane has the keyboard carries no such line and starts as before', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawnWithKeys($, true)

  expect((await firstText(ui))?.text).toBe('Release plan')
  expect(await shown(ui)).not.toContain(FOCUS_LINE)
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the summary of a pane that lacks the keyboard starts with the same line, and without it the line is gone', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const lacking = await drawnWithKeys($, false)
  await next(lacking, 2)

  const first = await firstText(lacking)
  expect(first?.text).toBe(FOCUS_LINE)
  expect(isHighlighted(first?.props ?? {})).toBe(true)
  expect((await lacking.findAll({ type: 'Text' }))[1]?.text).toBe('Release plan')
  await lacking.unmount()

  const holding = await drawnWithKeys($, true)
  expect((await firstText(holding))?.text).toBe('Release plan')
  expect(await shown(holding)).not.toContain(FOCUS_LINE)
  beneath.endBy('person')
  await answer
  await holding.unmount()
})

test('the buttons of a page and of the summary are drawn at least two cells apart', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawnWithKeys($, true)

  const pageRows = await buttonRows(ui)
  expect(pageRows).toHaveLength(1)
  expect(pageRows[0]?.children).toHaveLength(2)
  await next(ui, 2)
  const summaryRows = await buttonRows(ui)
  expect(summaryRows).toHaveLength(1)
  expect(summaryRows[0]?.children).toHaveLength(2)
  for (const row of [...pageRows, ...summaryRows]) {
    const gap = Math.max(Number(row.props['gap'] ?? 0), Number(row.props['columnGap'] ?? 0))
    expect(gap).toBeGreaterThanOrEqual(2)
  }
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

/** A body tall enough to show any page whole, so a layout test reads the page and not a scrollbar beside it. */
const WHOLE_PAGE_BODY = { offset: 0, bodyRows: 500 }

/** The pane as the engine draws it at a body width, with or without the keyboard, its body tall enough to show a page whole. */
const drawnAt = ($: Engine, bodyColumns: number, isFocused = true) => $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns, isFocused, scroll: WHOLE_PAGE_BODY } })

/** Whether a child is the Button of an option: the only buttons that carry a digit for a hotkey. */
const isOptionButton = (child: unknown) => isNode(child) && child.type === 'Button' && /^[1-9]$/.test(String(child.props?.['hotkey']))

/** The Boxes of the pane that hold an option's button, one per option in order: the option rows. */
const optionRowsOf = async (ui: Pane) => (await ui.findAll({ type: 'Box' })).filter(box => box.children.some(isOptionButton))

/** The bordered Boxes of the pane that hold a button. */
const borderedButtonsOf = async (ui: Pane) =>
  (await ui.findAll({ type: 'Box' })).filter(box => box.props['borderStyle'] !== undefined && box.children.some(child => isNode(child) && child.type === 'Button'))

/** The first child of each option row, as `[text, color]`: the spine of the row under the cursor, a blank of the same width in the others. */
const spinesOf = async (ui: Pane) => (await optionRowsOf(ui)).map(row => [textOf(row.children[0]), isNode(row.children[0]) ? row.children[0].props?.['color'] : undefined] as const)

/** The label each option's button is drawn with, in order. */
const buttonLabelsOf = async (ui: Pane) => (await optionRowsOf(ui)).map(row => String(row.children.filter(isNode).find(child => child.type === 'Button')?.props?.['label']))

const ACCENT = 'suggestion'
/** The mod's theme keys, and the engine's own key for the track of a progress bar it draws. */
const THEME_COLORS: readonly unknown[] = ['suggestion', 'success', 'warning', 'subtle', 'userMessageBackground']

/** Every color a drawn tree names, wherever a prop takes one. */
function colorsIn(node: unknown): unknown[] {
  if (!isNode(node)) return []
  const own = Object.entries(node.props ?? {}).filter(([name]) => /color$/i.test(name) && !/^(dimColor|borderDimColor)$/.test(name)).map(([, value]) => value)

  return [...own, ...(node.children ?? []).flatMap(colorsIn)]
}

const THREE_OPEN: Round = {
  title: 'Smoke do pane',
  questions: [
    { id: 'q1', title: 'Which branch?', options: [{ id: 'a', label: 'Main' }, { id: 'b', label: 'Release' }] },
    { id: 'q2', title: 'Which tag?', options: [{ id: 'a', label: 'Latest' }, { id: 'b', label: 'Next' }] },
    { id: 'q3', title: 'Which notes?', options: [{ id: 'a', label: 'Short' }, { id: 'b', label: 'Long' }] },
  ],
}

/** The pane's drawn rows from the top, one string per terminal row and an empty string for a blank row. */
const rowsOf = async (ui: Pane) => layoutRows(await ui.drawn())

/** The index of the first drawn row that holds `text`, failing the test when none does. */
function rowWith(rows: readonly string[], text: string): number {
  const at = rows.findIndex(row => row.includes(text))
  expect(at, `a row with ${text}`).toBeGreaterThanOrEqual(0)

  return at
}

/** Expects one blank row above the buttons row and one between it and the shortcut line, and the row above the blank to be `above`. */
function expectRoomyFooter(rows: readonly string[], buttonsText: string, above: string) {
  const at = rowWith(rows, buttonsText)
  expect(rows[at - 2], 'the row above the blank one').toContain(above)
  expect(rows[at - 1], 'the row above the buttons').toBe('')
  expect(rows[at + 1], 'the row below the buttons').toBe('')
  expect(rows[at + 2], 'the shortcut line').toContain('Esc close')
}

for (const columns of [80, 100, 120]) {
  test(`at ${columns} body columns a page is one column with no question list and no bordered box, and a blank row above and below the buttons`, async ($, on) => {
    const { beneath, clock } = await session(on, $, 'drawn')
    const answer = ask($, THREE_OPEN)
    await clock.settle()
    const ui = await drawnAt($, columns)

    const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
    expect(texts).not.toContain('Questions')
    expect(texts.some(text => text.includes('Summary & send'))).toBe(false)
    expect((await ui.findAll({ type: 'Box' })).filter(box => box.props['borderStyle'] !== undefined)).toHaveLength(0)
    const rows = await rowsOf(ui)
    expect(rows[0]).toContain('Smoke do pane')
    expect(rows[0]).toContain('Answered 0 / 3')
    expect(rows[rowWith(rows, 'Question 1 of 3')]).toBe('Question 1 of 3')
    expect(rows[rowWith(rows, 'Which branch?')]).toBe('Which branch?')
    expect(rowWith(rows, 'Question 1 of 3')).toBeLessThan(rowWith(rows, 'Which branch?'))
    expect(rowWith(rows, 'Which branch?')).toBeLessThan(rowWith(rows, 'Main'))
    expectRoomyFooter(rows, '← Back', 'Release')
    expect(rows.at(-1), 'the shortcut line is the last row').toContain('Esc close')
    beneath.endBy('person')
    await answer
    await ui.unmount()
  })

  test(`at ${columns} body columns the summary is one column with no question list and no bordered box, and a blank row above and below the buttons`, async ($, on) => {
    const { beneath, clock, store } = await session(on, $, 'drawn')
    store.leaveState(pressed(THREE_OPEN, keysOf('end')))
    const answer = ask($, THREE_OPEN)
    await clock.settle()
    const ui = await drawnAt($, columns)

    const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
    expect(texts).not.toContain('Questions')
    expect(texts.some(text => text.includes('Summary & send'))).toBe(false)
    expect((await ui.findAll({ type: 'Box' })).filter(box => box.props['borderStyle'] !== undefined)).toHaveLength(0)
    const rows = await rowsOf(ui)
    expect(rows[0]).toContain('Smoke do pane')
    expect(rows[rowWith(rows, 'Review your answers')]).toBe('Review your answers')
    expectRoomyFooter(rows, '← Back', 'Cannot send yet')
    beneath.endBy('person')
    await answer
    await ui.unmount()
  })
}

/**
 * Expects the title to run from the row under the place line to the row above the first blank one, whether it is drawn on one row or several, with exactly one blank row after its last row, the first option right below it, and one blank row between options.
 */
function expectTitleApart(rows: readonly string[], title: string, options: readonly string[]) {
  const words = title.split(' ')
  const place = rowWith(rows, 'Question 1 of')
  const blank = rows.indexOf('', place + 1)
  const firstOption = blank + 1
  expect(rows[place + 1], 'the first words of the title directly under the place line').toContain(words.slice(0, 2).join(' '))
  expect(rows[blank - 1], 'the last words of the title above the blank row').toContain(words.slice(-2).join(' '))
  expect(rows[firstOption], 'the first option right below the blank row').toContain(options[0])
  options.slice(1).forEach((label, index) => {
    const next = firstOption + 2 * (index + 1)
    expect(rows[next - 1], 'the blank row between options').toBe('')
    expect(rows[next], 'the next option').toContain(label)
  })
}

const pageRows = async ($: Engine, on: On, round: Round) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, round)
  await clock.settle()
  const ui = await drawnAt($, 120)
  const rows = await rowsOf(ui)
  beneath.endBy('person')
  await answer
  await ui.unmount()

  return rows
}

test('a two-option page has exactly one blank row between the question title and the first option', async ($, on) => {
  const rows = await pageRows($, on, { questions: [{ id: 'q1', title: 'Pick one', options: twoOptions }] })

  expectTitleApart(rows, 'Pick one', ['A', 'B'])
})

test('a six-option page has exactly one blank row between the question title and the first option', async ($, on) => {
  const rows = await pageRows($, on, { questions: [{ id: 'q1', title: 'Pick one', options: sixOptions }] })

  expectTitleApart(rows, 'Pick one', sixOptions.map(option => option.label))
})

test('a long question title has exactly one blank row after its last row and no blank row inside it', async ($, on) => {
  const title = 'Which of the many branches of this repository should the release be cut from when the freeze lifts on Friday afternoon?'
  const rows = await pageRows($, on, { questions: [{ id: 'q1', title, options: twoOptions }] })

  expectTitleApart(rows, title, ['A', 'B'])
})

test('a complete summary has a blank row between its last review row and the buttons, and one between the buttons and the shortcut line', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawnAt($, 100)
  await next(ui, 2)

  const rows = await rowsOf(ui)
  expect(rows.some(row => row.includes('Cannot send yet'))).toBe(false)
  expectRoomyFooter(rows, 'Send answers', 'Which tag?')
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the header shows the round title and the progress of the answers given, and still the progress with no title', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, THREE_OPEN)
  await clock.settle()
  const ui = await drawnAt($, 80)

  expect(await shown(ui)).toContain('Smoke do pane')
  expect(await shown(ui)).toContain('0 / 3')
  await ui.press({ key: 'option-1' })
  expect(await shown(ui)).toContain('1 / 3')
  const fills = (await ui.findAll({ type: 'Box' })).filter(box => box.props['backgroundColor'] === ACCENT)
  expect(fills.map(fill => fill.props['width'])).toEqual(['33%'])
  beneath.endBy('person')
  await answer
  await ui.unmount()

  const second = ask($, { questions: THREE_OPEN.questions }, 'toolu_2')
  await clock.settle()
  const untitled = await drawnAt($, 80)
  expect(await shown(untitled)).toContain('0 / 3')
  expect((await untitled.findAll({ type: 'Text' }))[0]?.text).not.toBe('Smoke do pane')
  beneath.endBy('person')
  await second
  await untitled.unmount()
})

test('the focus line still comes first while the pane lacks the keyboard in the one-column layout, and is gone once it has it', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const lacking = await drawnAt($, 120, false)
  expect((await firstText(lacking))?.text).toBe(FOCUS_LINE)
  await lacking.unmount()
  const holding = await drawnAt($, 120, true)
  expect((await firstText(holding))?.text).toBe('Release plan')
  expect(await shown(holding)).not.toContain(FOCUS_LINE)
  beneath.endBy('person')
  await answer
  await holding.unmount()
})

for (const columns of [120, 100, 80]) {
  test(`at ${columns} body columns every option is a spine row drawn whole, the spine on the chosen one, a ●/○ mark, no border and a blank row between options`, async ($, on) => {
    const { beneath, clock } = await session(on, $, 'drawn')
    const answer = ask($, LONG_ROUND)
    await clock.settle()
    const ui = await drawnAt($, columns)

    expect(await borderedButtonsOf(ui)).toHaveLength(0)
    const rows = await optionRowsOf(ui)
    expect(rows).toHaveLength(6)
    for (const [index, option] of LONG_OPTIONS.entries()) expect(textOf(rows[index])).toContain(option.label)
    expect(await spinesOf(ui)).toEqual([[' ', undefined], [' ', undefined], [' ', undefined], ['▌', ACCENT], [' ', undefined], [' ', undefined]])
    expect((await buttonLabelsOf(ui)).map(label => label[0])).toEqual(['○', '○', '○', '●', '○', '○'])
    expect(await shown(ui)).not.toContain('★')
    const container = (await ui.findAll({ type: 'Box' })).find(box => box.children.length === 6 && box.children.every(child => isNode(child) && (child.children ?? []).some(isOptionButton)))
    expect(container?.props['flexDirection']).toBe('column')
    expect(container?.props['gap']).toBe(1)
    const containerRows = layoutRows(container)
    expect(containerRows[0], 'the blank row between the title and the first option').toBe('')
    expect(containerRows.slice(1)).toHaveLength(6 + 5)
    await ui.press({ key: 'option-0' })
    expect(await shown(ui)).toContain('Question 2 of 2')
    expect(await spinesOf(ui)).toEqual([['▌', ACCENT], [' ', undefined]])
    expect((await buttonLabelsOf(ui)).map(label => label[0])).toEqual(['●', '○'])
    beneath.endBy('person')
    await answer
    await ui.unmount()
  })
}

test('an option row keeps the hotkey digit of its option, says recommended in italic on the recommended one only, and its press picks the option and opens the next page', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await drawnAt($, 80)

  const buttons = (await ui.findAll({ type: 'Button' })).filter(button => button.key?.startsWith('option-'))
  expect(buttons.map(button => button.props['hotkey'])).toEqual(['1', '2'])
  const rows = await optionRowsOf(ui)
  const [word] = await textsShowing(ui, 'recommended')
  expect(await textsShowing(ui, 'recommended')).toHaveLength(1)
  expect(word?.props['italic']).toBe(true)
  expect(word?.props['color']).toBeUndefined()
  expect(word?.props['dimColor']).toBeUndefined()
  expect(rows.map(row => textOf(row).includes('recommended'))).toEqual([false, true])
  await ui.press({ key: 'option-0' })
  expect(await shown(ui)).toContain('Question 2 of 2')
  expect((await optionLabels(ui)).every(label => label.includes('○'))).toBe(true)
  expect((await spinesOf(ui)).map(([text]) => text)).toEqual(['▌', ' '])
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the footer holds a Back and a highlighted Next apart, and one line of shortcuts', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawnAt($, 80)

  const [row] = await buttonRows(ui)
  const [back, next] = (row?.children ?? []).filter(isNode)
  expect(back?.props?.['label']).toBe('← Back')
  expect(next?.props?.['label']).toBe('Next →')
  expect(next?.props?.['variant']).toBe('primary')
  expect(back?.props?.['variant']).not.toBe('primary')
  expect((await ui.findAll({ type: 'Text' })).filter(text => text.text.includes('Esc close'))).toHaveLength(1)
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

/** Whether a Text is drawn in a color a person cannot read against the pane: the secondary gray, the inactive gray, or dimmed. */
const isMuted = (props: Record<string, unknown>) => props['color'] === 'subtle' || props['color'] === 'inactive' || props['dimColor'] === true

/** The Texts of a drawn pane whose whole text is `shown`. */
const textsShowing = async (ui: Pane, shown: string) => (await ui.findAll({ type: 'Text' })).filter(text => text.text === shown)

/** The runs of the Text that holds the shortcut line, as `[text, color]` pairs: a nested Text is one run, each string between them another with no color of its own. */
async function shortcutRuns(ui: Pane, last: string) {
  const line = (await ui.findAll({ type: 'Text' })).find(text => text.text.includes(last) && text.text.includes('Esc'))
  const runs = (line?.children ?? []).map(child => (isNode(child) ? ([textOf(child).trim(), child.props?.['color']] as const) : ([String(child).trim(), line?.props['color']] as const)))

  return { line, runs: runs.filter(([text]) => text !== '') }
}

for (const columns of [120, 100, 80]) {
  test(`at ${columns} body columns the page reads in the accent and the default foreground, with the question title bold and the progress labelled Answered`, async ($, on) => {
    const { beneath, clock } = await session(on, $, 'drawn')
    const answer = ask($, ROUND)
    await clock.settle()
    const ui = await drawnAt($, columns)
    await next(ui, 1)

    const colors = colorsIn(await ui.drawn())
    expect(colors).not.toContain('claude')
    expect(colors).toContain('suggestion')
    expect((await textsShowing(ui, 'Release plan'))[0]?.props['color']).toBe('suggestion')
    expect((await ui.findAll({ type: 'Box' })).filter(box => box.props['backgroundColor'] === 'suggestion').map(box => box.props['width'])).toEqual(['50%'])
    const [title] = await textsShowing(ui, 'Which tag?')
    expect(title?.props['bold']).toBe(true)
    expect(isMuted(title?.props ?? {})).toBe(false)
    const [place] = await textsShowing(ui, 'Question 2 of 2')
    expect(isMuted(place?.props ?? {})).toBe(false)
    expect((await spinesOf(ui)).map(([, color]) => color)).toEqual(['suggestion', undefined, undefined])
    expect(await shown(ui)).not.toContain('Progress')
    expect(await shown(ui)).toContain('Answered 1 / 2')
    beneath.endBy('person')
    await answer
    await ui.unmount()
  })
}

test('the page shortcut line shows each key in the accent and each word in the default foreground', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawnAt($, 80)

  const { line, runs } = await shortcutRuns(ui, 'close')
  expect(line?.text).toBe('↑↓ move · 1-2 pick · Enter pick · → skip · Esc close')
  const keys = runs.filter(([text]) => ['↑↓', '1-2', 'Enter', '→', 'Esc'].includes(text))
  expect(keys.map(([text]) => text)).toEqual(['↑↓', '1-2', 'Enter', '→', 'Esc'])
  for (const [, color] of keys) expect(color).toBe('suggestion')
  const words = runs.filter(([text]) => !['↑↓', '1-2', 'Enter', '→', 'Esc'].includes(text))
  expect(words.length).toBeGreaterThan(0)
  for (const [, color] of words) expect(color).toBeUndefined()
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the summary shortcut line shows each key in the accent and each word in the default foreground', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await drawnAt($, 80)
  await next(ui, 2)

  const { line, runs } = await shortcutRuns(ui, 'close')
  expect(line?.text).toBe('Enter send · ← back · Esc close')
  const keys = ['Enter', '←', 'Esc']
  expect(runs.filter(([text]) => keys.includes(text)).map(([text]) => text)).toEqual(keys)
  for (const [text, color] of runs) expect(color, text).toBe(keys.includes(text) ? 'suggestion' : undefined)
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the summary reads as a review: a bold heading, titles in one shared width, bold answers, a missing answer as a warning and a primary Send answers', async ($, on) => {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  store.leaveState(pressed(OPEN_ROUND, keysOf('return', 'right')))
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await drawnAt($, 80)

  const [heading] = await textsShowing(ui, 'Review your answers')
  expect(heading?.props['bold']).toBe(true)
  expect(await shown(ui)).not.toMatch(/^Summary$/m)
  const rows = (await ui.findAll({ type: 'Box' })).filter(box => box.key?.startsWith('summary-') === true)
  expect(rows).toHaveLength(2)
  const lefts = rows.map(row => row.children.filter(isNode)[0])
  expect(lefts.map(left => textOf(left).trim())).toEqual(['Which branch?', 'Which tag?'])
  expect(typeof lefts[0]?.props?.['width']).toBe('number')
  expect(lefts[1]?.props?.['width']).toBe(lefts[0]?.props?.['width'])
  const titles = await textsShowing(ui, 'Which branch?')
  expect(titles.some(title => title.props['color'] === undefined && !isMuted(title.props))).toBe(true)
  const [chosen] = await textsShowing(ui, 'Release')
  expect(chosen?.props['bold']).toBe(true)
  expect(chosen?.props['color']).toBeUndefined()
  const [missing] = await textsShowing(ui, '— not answered')
  expect(missing?.props['color']).toBe('warning')
  expect(await shown(ui)).not.toContain('needs an answer')
  const send = (await ui.findAll({ type: 'Button' })).find(button => button.key === 'send')
  expect(send?.props['label']).toBe('Send answers')
  expect(send?.props['hotkey']).toBe('s')
  expect(send?.props['variant']).toBe('primary')
  const back = (await ui.findAll({ type: 'Button' })).find(button => button.key === 'back')
  expect(back?.props['variant']).toBe('secondary')
  expect(colorsIn(await ui.drawn())).not.toContain('claude')
  expect(await shown(ui)).toContain('Answered 1 / 2')
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the summary says in italic that an answer is a recommendation not chosen and that a page was never opened', async ($, on) => {
  const { store } = await session(on, $, 'drawn')
  store.leaveState(step(step(startPending(ROUND, 'toolu_1'), 'accept'), 'forward'))
  const standing = await drawnAt($, 80)

  const [recommended] = await textsShowing(standing, '(recommended)')
  expect(recommended?.props['italic']).toBe(true)
  expect(isMuted(recommended?.props ?? {})).toBe(false)
  expect(await textsShowing(standing, '(not opened)')).toHaveLength(0)
  await standing.unmount()

  store.leaveState(step(startPending(ROUND, 'toolu_1'), 'summary'))
  const unopened = await drawnAt($, 80)
  const [opened] = await textsShowing(unopened, '(recommended)')
  const [never] = await textsShowing(unopened, '(recommended) (not opened)')
  for (const note of [opened, never]) {
    expect(note?.props['italic']).toBe(true)
    expect(isMuted(note?.props ?? {})).toBe(false)
  }
  await unopened.unmount()
})

test('no color but a theme key is drawn on a page, on the summary, or in the one-column layout', async ($, on) => {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  store.leaveState(pressed(OPEN_ROUND, keysOf('return', 'right')))
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await drawnAt($, 120)
  const seen: unknown[] = []
  seen.push(...colorsIn(await ui.drawn()))
  await ui.press({ key: 'back' })
  seen.push(...colorsIn(await ui.drawn()))
  await ui.unmount()
  const narrow = await drawnAt($, 80)
  seen.push(...colorsIn(await narrow.drawn()))

  expect(seen.length).toBeGreaterThan(0)
  for (const color of seen) expect(THEME_COLORS, `color ${String(color)}`).toContain(color)
  beneath.endBy('person')
  await answer
  await narrow.unmount()
})

/** `count` blank rows, none when absent. */
const blankRows = (count: unknown) => Array.from({ length: Number(count ?? 0) }, () => '')

/** The rows of a column's children, one above the next with `gap` blank rows between. */
const stackedRows = (children: string[][], gap: unknown) => children.flatMap((rows, at) => [...(at > 0 ? blankRows(gap) : []), ...rows])

/** The rows of a row's children, side by side: as many as the tallest child, each the texts of the children on that row. */
const besideRows = (children: string[][]) =>
  Array.from({ length: Math.max(0, ...children.map(rows => rows.length)) }, (_, row) => children.map(rows => rows[row] ?? '').filter(text => text !== '').join(' '))

/** The rows of what a Box holds, before its border and margins. */
function insideRows(props: Record<string, unknown>, children: string[][]) {
  if (typeof props['height'] === 'number') return blankRows(props['height'])

  return props['flexDirection'] === 'column' ? stackedRows(children, props['gap']) : besideRows(children)
}

/**
 * The terminal rows a drawn tree takes, one string per row and an empty string for a blank one: a text or a button is one row, a column stacks its children with the gap between them, a row is as tall as its tallest child and shows the children's rows side by side, a border adds a blank row above and below, a margin adds blank rows outside.
 *
 * Only what the pane draws is counted here: it sets no padding above or below, a wrapped line counts as one, and the engine's progress bar is one row.
 */
function layoutRows(node: unknown): string[] {
  if (!isNode(node)) return typeof node === 'string' ? [node] : []
  if (node.type !== 'Box') return [textOf(node).replace(/\s+/g, ' ').trim() || String(node.type)]
  const props = node.props ?? {}
  const children = (node.children ?? []).filter(child => child !== undefined && child !== null && child !== false).map(layoutRows)
  const border = blankRows(props['borderStyle'] === undefined ? 0 : 1)

  return [...blankRows(props['marginTop'] ?? props['marginY']), ...border, ...insideRows(props, children), ...border, ...blankRows(props['marginBottom'] ?? props['marginY'])]
}

/** The number of terminal rows a drawn tree takes. */
const rowsDrawn = (node: unknown) => layoutRows(node).length

const twoOptions = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]
const sixOptions = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, label: `Option ${id}` }))

/** The rows the open asked for and the rows the pane drew once the round reached its page, for a pane that has or lacks the keyboard. */
async function askedAndDrawn($: Engine, on: On, round: Round, options: { isFocused: boolean; presses: number }) {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, round)
  await clock.settle()
  const ui = await drawnAt($, 80, options.isFocused)
  await next(ui, options.presses)
  const drawnRows = rowsDrawn(await ui.drawn())
  const asked = beneath.opens[0]?.rows ?? 0
  beneath.endBy('person')
  await answer
  await ui.unmount()

  return { asked, drawnRows }
}

test('a two-option page without the keyboard asks for exactly the rows it draws, focus line included', async ($, on) => {
  const { asked, drawnRows } = await askedAndDrawn($, on, { questions: [{ id: 'q1', title: 'Pick', options: twoOptions }] }, { isFocused: false, presses: 0 })

  expect(drawnRows).toBeGreaterThan(0)
  expect(asked).toBe(drawnRows)
})

test('a two-option page with the keyboard asks for at least the rows it draws', async ($, on) => {
  const { asked, drawnRows } = await askedAndDrawn($, on, { questions: [{ id: 'q1', title: 'Pick', options: twoOptions }] }, { isFocused: true, presses: 0 })

  expect(asked).toBeGreaterThanOrEqual(drawnRows)
})

test('a six-option page without the keyboard asks for at least the rows it draws', async ($, on) => {
  const full: Round = { questions: ['q1', 'q2', 'q3'].map(id => ({ id, title: `Question ${id}`, options: sixOptions })) }
  const { asked, drawnRows } = await askedAndDrawn($, on, full, { isFocused: false, presses: 0 })

  expect(drawnRows).toBeGreaterThanOrEqual(6 * 3)
  expect(asked).toBeGreaterThanOrEqual(drawnRows)
})

test('a summary of ten questions with one unanswered and no keyboard asks for at least the rows it draws, the warning line included', async ($, on) => {
  const questions = Array.from({ length: 10 }, (_, index) => ({
    id: `q${index}`,
    title: `Question ${index}`,
    options: twoOptions,
    ...(index === 4 ? {} : { recommended: 'a' }),
  }))
  const { asked, drawnRows } = await askedAndDrawn($, on, { questions }, { isFocused: false, presses: 10 })

  expect(drawnRows).toBeGreaterThanOrEqual(10 + 1 + 1)
  expect(asked).toBeGreaterThanOrEqual(drawnRows)
})

test('both opens of a round ask for 120 body columns beside the rows', async ($, on) => {
  const drawnSession = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await drawnSession.clock.settle()
  expect(drawnSession.beneath.opens.map(open => open.columns)).toEqual([120, 120])
  expect(drawnSession.beneath.opens.every(open => open.rows !== undefined)).toBe(true)
  drawnSession.beneath.endBy('person')
  await answer
})

/** The elements of a drawn tree in the order they are drawn, each as `[type, text]`, for the types asked for. */
function drawnOrder(node: unknown, types: readonly string[]): Array<[string, string]> {
  if (!isNode(node)) return []
  const shownText = node.type === 'Markdown' ? String(node.props?.['text']) : textOf(node).replace(/\s+/g, ' ').trim()
  const own: Array<[string, string]> = types.includes(String(node.type)) ? [[String(node.type), shownText]] : []

  return [...own, ...(node.children ?? []).flatMap(child => drawnOrder(child, types))]
}

/** The nodes from the root down to the first one that matches, or undefined when nothing matches. */
function pathTo(node: unknown, matches: (node: Node) => boolean): Node[] | undefined {
  if (!isNode(node)) return undefined
  if (matches(node)) return [node]
  for (const child of node.children ?? []) {
    const below = pathTo(child, matches)
    if (below !== undefined) return [node, ...below]
  }

  return undefined
}

const CONTEXT = '## Why now\n\nThe **release** branch freezes on Friday.\n\n- Option one ships today\n- Option two ships Monday'
const SHORT_DESCRIPTION = 'Ships to staging on every merge; costs one runner minute per push.'
const LONG_DESCRIPTION = 'Runs the whole suite on every push and keeps the artifacts for a month. '.repeat(6).trim().slice(0, 400)

const contextRound = (): Round => ({
  questions: [
    {
      id: 'q1',
      title: 'Which pipeline?',
      context: CONTEXT,
      options: [
        { id: 'a', label: 'Nightly', description: SHORT_DESCRIPTION },
        { id: 'b', label: 'Manual' },
        { id: 'c', label: 'Every push', description: LONG_DESCRIPTION },
      ],
    },
  ],
})

test('a page draws the title, then the context as markdown verbatim, then each option with its description under its label', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, contextRound())
  await clock.settle()
  const ui = await drawnAt($, 80)

  const order = drawnOrder(await ui.drawn(), ['Text', 'Markdown', 'Button']).filter(([, text]) => text !== '')
  const positionOf = (text: string) => order.findIndex(([, drawnText]) => drawnText.includes(text))
  const markdownAt = order.findIndex(([type]) => type === 'Markdown')
  expect(order[markdownAt]?.[1]).toBe(CONTEXT)
  expect(positionOf('Which pipeline?')).toBeLessThan(markdownAt)
  expect(markdownAt).toBeLessThan(positionOf('Nightly'))
  expect(positionOf('Nightly')).toBeLessThan(positionOf(SHORT_DESCRIPTION))
  expect(positionOf(SHORT_DESCRIPTION)).toBeLessThan(positionOf('Manual'))
  expect(positionOf('Manual')).toBeLessThan(positionOf('Every push'))
  expect(positionOf('Every push')).toBeLessThan(positionOf(LONG_DESCRIPTION))
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the context and the descriptions are drawn in the default foreground, wrapped and never cut', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, contextRound())
  await clock.settle()
  const ui = await drawnAt($, 80)

  expect(LONG_DESCRIPTION).toHaveLength(400)
  const [context] = await ui.findAll({ type: 'Markdown' })
  expect(context?.props['text']).toBe(CONTEXT)
  expect(isMuted(context?.props ?? {})).toBe(false)
  for (const description of [SHORT_DESCRIPTION, LONG_DESCRIPTION]) {
    const [text] = await textsShowing(ui, description)
    expect(text?.props['wrap']).toBe('wrap')
    expect(text?.props['color']).toBeUndefined()
    expect(isMuted(text?.props ?? {})).toBe(false)
  }
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('a description starts past the spine and the mark of its option, and an option without one draws no extra row', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, contextRound())
  await clock.settle()
  const ui = await drawnAt($, 80)

  const tree = await ui.drawn()
  const [nightly] = await optionRowsOf(ui)
  const labelColumn = Number(nightly?.props['gap'] ?? 0) + textOf(nightly?.children[0]).length + '● '.length
  const path = pathTo(tree, node => node.type === 'Text' && node.props?.['wrap'] === 'wrap' && textOf(node).trim() === SHORT_DESCRIPTION) ?? []
  const indent = path.reduce((sum, node) => sum + Number(node.props?.['marginLeft'] ?? node.props?.['paddingLeft'] ?? 0), 0)
  expect(indent).toBeGreaterThanOrEqual(labelColumn)
  expect(await optionLabels(ui)).toEqual(['○ Nightly', '○ Manual', '○ Every push'])
  const rows = layoutRows(tree)
  const manual = rows.findIndex(row => row.includes('Manual'))
  expect(rows[manual - 1]).toBe('')
  expect(rows[manual + 1]).toBe('')
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('a page of a question with neither a context nor a description draws no markdown and no extra row', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, { questions: [{ id: 'q1', title: 'Pick', options: twoOptions }] })
  await clock.settle()
  const ui = await drawnAt($, 80)

  expect(await ui.findAll({ type: 'Markdown' })).toHaveLength(0)
  const rows = layoutRows(await ui.drawn())
  const at = rows.findIndex(row => row === 'Pick')
  expect(rows.slice(at, at + 5)).toEqual(['Pick', '', '▌ ○ A', '', 'Text ○ B'])
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('an empty context and an empty description draw nothing', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, { questions: [{ id: 'q1', title: 'Pick', context: '', options: [{ id: 'a', label: 'A', description: '' }, { id: 'b', label: 'B' }] }] })
  await clock.settle()
  const ui = await drawnAt($, 80)

  expect(await ui.findAll({ type: 'Markdown' })).toHaveLength(0)
  expect((await ui.findAll({ type: 'Text' })).filter(text => text.props['wrap'] === 'wrap').map(text => text.text)).toEqual(['Pick'])
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

/** The rows each round's open asked for, the rounds asked one after another in one session, each ended before the next. */
async function askedFor($: Engine, on: On, ...rounds: Round[]) {
  const { beneath, clock } = await session(on, $, 'drawn')
  for (const [index, round] of rounds.entries()) {
    const answer = ask($, round, `toolu_${index}`)
    await clock.settle()
    beneath.endBy('person')
    await answer
  }

  return rounds.map((_, index) => beneath.opens[index * 2]?.rows ?? 0)
}

/** The widest body the tests draw a page at. */
const WIDEST_BODY = 80

test('a round with empty new fields asks for the rows of its tallest page as a round without them', async ($, on) => {
  const second = { id: 'q2', title: 'Pick again', options: twoOptions }
  const [plain, empty] = await askedFor(
    $,
    on,
    { questions: [{ id: 'q1', title: 'Pick', options: sixOptions }, second] },
    { questions: [{ id: 'q1', title: 'Pick', context: '', options: sixOptions.map(option => ({ ...option, description: '' })) }, second] },
  )

  expect(empty).toBe(plain)
})

test('a three-line context and a 200-character description ask for at least their wrapped rows more', async ($, on) => {
  const [bare, detailed] = await askedFor(
    $,
    on,
    { questions: [{ id: 'q1', title: 'Pick', options: twoOptions }] },
    { questions: [{ id: 'q1', title: 'Pick', context: 'one\ntwo\nthree', options: [{ id: 'a', label: 'A', description: 'x'.repeat(200) }, { id: 'b', label: 'B' }] }] },
  )

  expect((detailed ?? 0) - (bare ?? 0)).toBeGreaterThanOrEqual(3 + Math.ceil(200 / WIDEST_BODY))
})

test('a long one-line context and a description with newlines ask for their wrapped rows too', async ($, on) => {
  const [bare, detailed] = await askedFor(
    $,
    on,
    { questions: [{ id: 'q1', title: 'Pick', options: twoOptions }] },
    { questions: [{ id: 'q1', title: 'Pick', context: 'y'.repeat(300), options: [{ id: 'a', label: 'A', description: 'first\nsecond\nthird' }, { id: 'b', label: 'B' }] }] },
  )

  expect((detailed ?? 0) - (bare ?? 0)).toBeGreaterThanOrEqual(Math.ceil(300 / WIDEST_BODY) + 3)
})

test('the tallest page decides the rows, not the sum of the pages', async ($, on) => {
  const tall = { id: 'q1', title: 'Tall', context: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj', options: twoOptions }
  const plain = { id: 'q2', title: 'Plain', options: twoOptions }
  const [withPlain, withTallTwice, withoutTall] = await askedFor(
    $,
    on,
    { questions: [tall, plain] },
    { questions: [tall, { ...tall, id: 'q2' }] },
    { questions: [{ ...plain, id: 'q1' }, plain] },
  )

  expect(withTallTwice).toBe(withPlain)
  expect(withPlain ?? 0).toBeGreaterThanOrEqual((withoutTall ?? 0) + 10)
})

test('the summary still decides the rows when it is taller than every page', async ($, on) => {
  const many = (extra: Record<string, unknown>) => Array.from({ length: 10 }, (_, index) => ({ id: `q${index}`, title: `Question ${index}`, options: twoOptions, ...(index === 0 ? extra : {}) }))
  const [withContext, without] = await askedFor($, on, { questions: many({ context: 'one\ntwo' }) }, { questions: many({}) })

  expect(withContext).toBe(without)
})

/** The track and thumb rows a mounted pane draws at its right edge, top to bottom: `│` for the track and `┃` for the thumb. */
const barOf = async (ui: Pane) => (await ui.findAll({ type: 'Text' })).map(text => text.text).filter(text => text === '│' || text === '┃')

/** Where the thumb sits in a drawn bar: the column's rows, the first thumb row and the thumb's length. */
const thumbIn = (bar: readonly string[]) => ({ rows: bar.length, first: bar.indexOf('┃'), length: bar.filter(row => row === '┃').length })

/** The pane drawn with its window over the page: `offset` rows scrolled, `bodyRows` shown. */
const scrolledTo = ($: Engine, offset: number, bodyRows: number) => $.ui.mount({ ...PANE, props: { ...PANE.props, scroll: { offset, bodyRows } } })

/** A page whose context and six options with their descriptions are far taller than ten rows. */
const longRound = (): Round => ({
  questions: [{ id: 'q1', title: 'Which pipeline?', context: CONTEXT.repeat(4), options: sixOptions.map(option => ({ ...option, description: LONG_DESCRIPTION })) }],
})

/** The engine telling the mod how many rows the tree has, as it does when the person scrolls the pane. */
const reportRows = ($: Engine, offset: number, bodyRows: number, contentRows: number) =>
  $.ui.scroll({ component: 'Pane', requestId: PANE_ID, offset, by: offset, bodyRows, contentRows, origin: { kind: 'person' } })

const THUMB_CASES: ReadonlyArray<readonly [contentRows: number, bodyRows: number, offset: number, first: number, length: number]> = [
  [40, 20, 0, 0, 10],
  [40, 20, 20, 30, 10],
  [40, 20, 10, 15, 10],
  [1000, 20, 0, 0, 1],
  [21, 20, 1, 2, 19],
]

for (const [contentRows, bodyRows, offset, first, length] of THUMB_CASES) {
  test(`a thumb for ${contentRows} rows seen through ${bodyRows} at offset ${offset} starts at row ${first} and is ${length} rows long`, () => {
    expect(thumbPlacement(contentRows, bodyRows, offset)).toEqual({ first, length })
  })
}

test('a thumb at the end of the content ends on the last row of the window', () => {
  for (const [contentRows, bodyRows] of [[21, 20], [40, 20], [1000, 20], [33, 7]] as const) {
    const placement = thumbPlacement(contentRows, bodyRows, contentRows - bodyRows)

    expect((placement?.first ?? 0) + (placement?.length ?? 0), `${contentRows} rows through ${bodyRows}`).toBe(contentRows)
  }
})

test('content that fits the window has no thumb', () => {
  expect(thumbPlacement(20, 20, 0)).toBeUndefined()
  expect(thumbPlacement(5, 20, 0)).toBeUndefined()
})

test('a page taller than the body draws a track as tall as the window reaches, with the thumb inside the visible rows', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, longRound())
  await clock.settle()
  const top = await scrolledTo($, 0, 10)
  const atTop = thumbIn(await barOf(top))
  await top.unmount()
  const lower = await scrolledTo($, 7, 10)
  const atSeven = thumbIn(await barOf(lower))

  expect(atTop.rows).toBe(10)
  expect(atTop.first).toBe(0)
  expect(atTop.length).toBeGreaterThanOrEqual(1)
  expect(atTop.length).toBeLessThan(10)
  expect(atSeven.rows).toBe(17)
  expect(atSeven.first).toBeGreaterThan(7)
  expect(atSeven.first + atSeven.length).toBeLessThanOrEqual(17)
  beneath.endBy('person')
  await answer
  await lower.unmount()
})

test('the thumb is in the accent and the track in the default foreground', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, longRound())
  await clock.settle()
  const ui = await scrolledTo($, 3, 10)

  const bars = (await ui.findAll({ type: 'Text' })).filter(text => text.text === '│' || text.text === '┃')
  expect(bars.some(text => text.text === '┃')).toBe(true)
  for (const text of bars) expect(text.props['color'], text.text).toBe(text.text === '┃' ? ACCENT : undefined)
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the row count the engine reports takes the place of the estimate on the next draw', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, longRound())
  await clock.settle()
  const before = await scrolledTo($, 5, 10)
  const estimated = thumbIn(await barOf(before))
  await before.unmount()
  await reportRows($, 5, 10, 25)
  const after = await scrolledTo($, 5, 10)

  expect(estimated.length).not.toBe(4)
  expect(thumbIn(await barOf(after))).toEqual({ rows: 15, first: 7, length: 4 })
  beneath.endBy('person')
  await answer
  await after.unmount()
})

test('a row count the engine reported for one page is not used for the next page', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const round: Round = { questions: [longRound().questions[0] as Round['questions'][number], { id: 'q2', title: 'Pick', options: twoOptions }] }
  const answer = ask($, round)
  await clock.settle()
  const before = await scrolledTo($, 0, 10)
  await before.unmount()
  await reportRows($, 0, 10, 1000)
  const first = await scrolledTo($, 0, 10)
  const reported = thumbIn(await barOf(first))
  await next(first, 1)
  await first.unmount()
  const second = await scrolledTo($, 0, 10)

  expect(reported.length).toBe(1)
  expect(thumbIn(await barOf(second)).length).toBeGreaterThan(1)
  beneath.endBy('person')
  await answer
  await second.unmount()
})

test('a page that fits the body draws no track and no thumb', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, { questions: [{ id: 'q1', title: 'Pick', options: twoOptions }] })
  await clock.settle()
  const ui = await scrolledTo($, 0, 40)

  expect(await barOf(ui)).toEqual([])
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the summary of a two-question round that fits the body draws no track and no thumb', async ($, on) => {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  store.leaveState(pressed(OPEN_ROUND, keysOf('end')))
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await scrolledTo($, 0, 40)

  expect(await barOf(ui)).toEqual([])
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('the summary taller than the body draws the same track and thumb as a page', async ($, on) => {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  store.leaveState(pressed(OPEN_ROUND, keysOf('end')))
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await scrolledTo($, 2, 8)

  const placed = thumbIn(await barOf(ui))
  expect(placed.rows).toBe(10)
  expect(placed.first).toBeGreaterThanOrEqual(2)
  expect(placed.length).toBeGreaterThanOrEqual(1)
  beneath.endBy('person')
  await answer
  await ui.unmount()
})
