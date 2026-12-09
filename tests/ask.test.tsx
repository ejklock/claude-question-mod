import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { ClientKeyEvent, On, PaneCloseInput, PaneOpenArgs, RegisteredToolSpec, RenderSurface, UiOpenResult } from 'claude-code'

import { acceptedAnswers, givenAnswers, roundSchema } from '../core/round'
import type { Round } from '../core/round'
import { choose, keyAction, paneKeyAction, startPending, step } from '../hooks/pane'
import type { PaneAction } from '../hooks/pane'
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

const MOST_ASKS = 20

const NARROW = { isPlaced: false, reason: 'unasked below 144 columns (62 now)' } as const

/** What the engine's question dialog was asked: the question, its chip and the option labels. */
type Asked = { question: string; header: string; labels: string[] }

/** What the person does in the dialog: the label or text they give, or undefined when they dismiss it. */
type Reply = (asked: Asked, index: number) => string | undefined | Promise<string | undefined>

type Seen = {
  opens: PaneOpenArgs[]
  closes: PaneCloseInput[]
  toasts: string[]
  statuses: Array<string | undefined>
  tools: RegisteredToolSpec[]
  commands: string[]
  asks: Asked[]
}

/** The engine beneath the mod: it places or leaves undrawn a pane, ends a wait when the pane closes, and answers the question dialog as the person would. */
type Beneath = Seen & {
  endBy: (kind: 'person' | 'unload') => void
  vanish: () => void
  reply: (reply: Reply) => void
}

/** Answers the engine's question dialog as the person would, noting each ask in `asks`. */
function answerDialog(on: On, asks: Asked[], replyOf: () => Reply): void {
  on('tool.call', { tool: 'AskUserQuestion' }, async (_, e) => {
    const [question] = e.questions
    if (question === undefined) return { deny: 'no question asked' }
    const asked = { question: question.question, header: question.header, labels: question.options.map(option => option.label) }
    asks.push(asked)
    // A person gives up on a dialog that keeps coming back; so does this one, and a loop that never ends fails by assertion.
    if (asks.length > MOST_ASKS) return { deny: 'the person gave up on the dialog' }
    const given = await replyOf()(asked, asks.length - 1)
    if (given === undefined) return { deny: 'the person dismissed the dialog' }

    return { result: { questions: e.questions, answers: { [asked.question]: given } } }
  })
}

function standIn(on: On, seat: Seat, refusal?: string, surfaces: readonly RenderSurface[] = ['terminal']): Beneath {
  const seen: Seen = { opens: [], closes: [], toasts: [], statuses: [], tools: [], commands: [], asks: [] }
  let isPlaced = seat === 'drawn'
  let isOpen = false
  let end: ((result: UiOpenResult) => void) | undefined
  let replyWith: Reply = () => undefined

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => {
    seen.tools.push(e)

    return { value: { tool: `mcp__${PLUGIN}__${e.name}` } }
  })
  on('command.register', (_, e) => {
    seen.commands.push(e.name)

    return { value: { command: e.name } }
  })
  on('session.surfaces', () => ({ value: surfaces }))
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
    if (seat === 'narrow') return { value: NARROW }
    if (e.wait === undefined) {
      isPlaced = true

      return { value: { isPlaced: true } }
    }

    return new Promise(resolve => {
      end = result => resolve({ value: result })
    })
  })
  on('ui.close', (_, e) => {
    seen.closes.push(e)
    isOpen = false
    end?.({ isPlaced: true, origin: e.origin, ...(e.value === undefined ? {} : { value: e.value }) })
    end = undefined

    return { value: undefined }
  })
  answerDialog(on, seen.asks, () => replyWith)

  return {
    ...seen,
    endBy: kind => {
      isOpen = false
      end?.({ isPlaced: true, origin: { kind } })
      end = undefined
    },
    // The pane is gone from the engine's list while the call that opened it still waits.
    vanish: () => {
      isOpen = false
    },
    reply: reply => {
      replyWith = reply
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
  expect(description).not.toContain('/question')
  expect(description).toContain('question by question')
  expect(description).toContain('offers to accept every recommendation')
  expect(beneath.commands).toEqual([])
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

const SIX_OPTIONS: Round = {
  title: 'Release plan',
  questions: [{ id: 'q1', title: 'Which channel?', options: ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, label: `Channel ${id.toUpperCase()}` })), recommended: 'd' }],
}

const THREE_QUESTIONS: Round = {
  questions: [...ROUND.questions, { id: 'q3', title: 'Which notes?', options: [{ id: 'a', label: 'Short' }, { id: 'b', label: 'Long' }] }],
}

/** What this mod draws above the dialog the engine opens for `asked`, as the terminal shows it. */
async function drawnAbove($: Engine, asked: Asked) {
  const options = asked.labels.map(label => ({ label, description: '' }))
  const ui = await $.ui.mount({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'AskUserQuestion',
    props: { tool: 'AskUserQuestion', questions: [{ question: asked.question, header: asked.header, options, multiSelect: false }] },
  })
  const rows = (await ui.findAll({ type: 'Text' })).map(text => text.text)
  await ui.unmount()

  return rows
}

const REVIEW = 'Review one by one'

const OFFER_HEADER = 'Recommended'

/** Answers each offer by reviewing, then the dialogs that follow as `reply` does, counting them from the first one after the offer. */
const reviewing = (reply: Reply): Reply => {
  let since = -1

  return asked => {
    if (asked.header === OFFER_HEADER) {
      since = -1

      return REVIEW
    }
    since += 1

    return reply(asked, since)
  }
}

test('a narrow terminal asks the native dialog once per question in order and returns the recommended options', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(reviewing(asked => asked.labels[0]))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toBeUndefined()
  expect(sentText(result)).toBe(SENT_RECOMMENDED)
  expect(beneath.asks.slice(1).map(asked => asked.question)).toEqual(['Which branch?', 'Which tag?'])
  expect(beneath.opens).toHaveLength(1)
  expect(beneath.closes).toHaveLength(1)
  expect(beneath.closes[0]).toMatchObject({ id: PANE_ID })
  expect(beneath.toasts).toEqual([])
  expect(beneath.statuses).toEqual([])
})

test('the tool answers with the JSON text as its result, the only shape the engine accepts for a plugin tool', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(asked => asked.labels[0])

  const result = await ask($, ROUND)
  await clock.settle()

  expect('result' in result ? result.result : undefined).toBe(SENT_RECOMMENDED)
  expect(sentText(result)).toBe(SENT_RECOMMENDED)
})

test('choosing the other option in the dialog returns that option', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(reviewing((asked, index) => (index === 0 ? 'a) Main' : asked.labels[0])))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"a"},{"id":"q2","choice":"a"}]}')
})

test('dismissing the dialog on a later question returns a cancelled round with the answers given before it', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(reviewing((asked, index) => (index === 0 ? asked.labels[0] : undefined)))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toBeUndefined()
  expect(sentText(result)).toBe('{"cancelled":true,"answers":[{"id":"q1","choice":"b"}]}')
  expect(beneath.asks).toHaveLength(3)
})

test('dismissing the first question after reviewing returns a cancelled round with no answers', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(reviewing(() => undefined))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(sentText(result)).toBe('{"cancelled":true,"answers":[]}')
  expect(beneath.asks).toHaveLength(2)
})

test('a question with no recommendation lists its options in order with none marked', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(asked => asked.labels[1])

  const result = await ask($, OPEN_ROUND)
  await clock.settle()

  expect(beneath.asks[1]?.labels).toEqual(['a) Latest', 'b) Next'])
  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"a"},{"id":"q2","choice":"b"}]}')
})

test('each dialog names its place in the chip, shows the title as the question and the recommended option first with a star', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(asked => asked.labels[0])

  await ask($, THREE_QUESTIONS)
  await clock.settle()

  expect(beneath.asks.map(asked => asked.header)).toEqual(['1 of 3', '2 of 3', '3 of 3'])
  expect(beneath.asks.map(asked => asked.question)).toEqual(['Which branch?', 'Which tag?', 'Which notes?'])
  expect(beneath.asks[0]?.labels).toEqual(['b) Release ★', 'a) Main'])
  expect(beneath.asks[1]?.labels).toEqual(['a) Latest ★', 'b) Next', 'c) Beta'])
  expect(beneath.asks[2]?.labels).toEqual(['a) Short', 'b) Long'])
})

test('with six options the dialog holds the recommended and the next three, and the rows above list all six', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const seenAbove: string[][] = []
  beneath.reply(async asked => {
    seenAbove.push(await drawnAbove($, asked))

    return asked.labels[0]
  })

  const result = await ask($, SIX_OPTIONS)
  await clock.settle()

  expect(beneath.asks[0]?.labels).toEqual(['d) Channel D ★', 'a) Channel A', 'b) Channel B', 'c) Channel C'])
  const rows = seenAbove[0] ?? []
  expect(rows.length).toBeLessThanOrEqual(12)
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) expect(rows.some(row => row.startsWith(`${id}) Channel ${id.toUpperCase()}`)), id).toBe(true)
  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"d"}]}')
})

test('with five options and no recommendation the dialog holds the first four in order', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(asked => asked.labels[0])
  const five: Round = { questions: [{ id: 'q1', title: 'Pick', options: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: id.toUpperCase() })) }] }

  await ask($, five)
  await clock.settle()

  expect(beneath.asks[0]?.labels).toEqual(['a) A', 'b) B', 'c) C', 'd) D'])
})

test('an option beyond the dialog four is answered by typing its id or its exact label under Other', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const typed = ['e', 'Channel F']
  beneath.reply((_, index) => typed[index])
  const twice: Round = {
    questions: [
      { id: 'q1', title: 'Which channel?', options: SIX_OPTIONS.questions[0]?.options ?? [], recommended: 'd' },
      { id: 'q2', title: 'And another?', options: SIX_OPTIONS.questions[0]?.options ?? [] },
    ],
  }

  const result = await ask($, twice)
  await clock.settle()

  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"e"},{"id":"q2","choice":"f"}]}')
})

test('text that names no option asks the same question again with a line above saying so', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const seenAbove: string[][] = []
  const replies = ['whatever', undefined]
  beneath.reply(async (asked, index) => {
    seenAbove.push(await drawnAbove($, asked))

    return index === 0 ? replies[0] : asked.labels[0]
  })

  const result = await ask($, aloneRound(['a', 'b'], 'b'))
  await clock.settle()

  expect(beneath.asks).toHaveLength(2)
  expect(beneath.asks[1]).toEqual(beneath.asks[0])
  expect(seenAbove[0]?.join('\n')).not.toMatch(/no option/i)
  expect(seenAbove[1]?.join('\n')).toMatch(/^Type the id of one option: "whatever" named no option, or more than one$/)
  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"b"}]}')
})

test('the rows above the dialog are drawn only while this round is asking and only for its dialog', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const other: Asked = { question: 'Another question?', header: 'Other', labels: ['Yes', 'No'] }
  const during: Record<string, string[]> = {}
  beneath.reply(async asked => {
    during.own = await drawnAbove($, asked)
    during.other = await drawnAbove($, other)

    return asked.labels[0]
  })
  const before = await drawnAbove($, { question: 'Which channel?', header: '1 of 1', labels: ['d) Channel D ★'] })

  await ask($, SIX_OPTIONS)
  await clock.settle()
  const after = await drawnAbove($, { question: 'Which channel?', header: '1 of 1', labels: ['d) Channel D ★'] })

  expect(before).toEqual([])
  expect(during.own?.length).toBeGreaterThan(1)
  expect(during.other).toEqual([])
  expect(after).toEqual([])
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

test('the question command is not registered', async ($, on) => {
  const { beneath } = await session(on, $, 'drawn')

  expect(beneath.commands).toEqual([])
})

/** A round of one question per reply, each with the same two options, so a reply is the only thing that differs. */
const twoOptionsAsked = (count: number): Round => ({
  questions: Array.from({ length: count }, (_, index) => ({
    id: `q${index + 1}`,
    title: `Question ${index + 1}?`,
    options: [{ id: 'a', label: 'Main' }, { id: 'b', label: 'Release' }],
    recommended: 'b',
  })),
})

const choicesOf = (result: Awaited<ReturnType<typeof ask>>) => (JSON.parse(sentText(result)) as { answers: Array<{ choice: string }> }).answers.map(answer => answer.choice)

test('a typed reply answers the option its shown label, its id or its exact label names, with spaces around it ignored', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const typed = ['a) Main', 'a', 'Main', ' a ', ' Main  ']
  beneath.reply(reviewing((_, index) => typed[index]))

  const result = await ask($, twoOptionsAsked(typed.length))
  await clock.settle()

  expect(choicesOf(result)).toEqual(['a', 'a', 'a', 'a', 'a'])
  expect(beneath.asks).toHaveLength(typed.length + 1)
})

test('a reply that is one option id and another option label is asked again until it names one option', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const above: string[][] = []
  const typed = ['2', '1']
  beneath.reply(async (asked, index) => {
    above.push(await drawnAbove($, asked))

    return typed[index]
  })
  const crossed: Round = { questions: [{ id: 'q1', title: 'How many?', options: [{ id: '1', label: '2' }, { id: '2', label: '4' }] }] }

  const result = await ask($, crossed)
  await clock.settle()

  expect(beneath.asks).toHaveLength(2)
  expect(above[1]?.join('\n')).toMatch(/type the id/i)
  expect(choicesOf(result)).toEqual(['1'])
})

test('a reply that is the label of two options is asked again, and a shown label is never ambiguous', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const same: Round = { questions: [{ id: 'q1', title: 'Which one?', options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'Yes' }], recommended: 'a' }] }
  beneath.reply((_, index) => ['Yes', 'b'][index])

  const typed = await ask($, same)
  await clock.settle()

  expect(beneath.asks).toHaveLength(2)
  expect(choicesOf(typed)).toEqual(['b'])

  const picked = beneath.asks.length
  beneath.reply(asked => asked.labels[0])
  const shownLabel = await ask($, same, 'toolu_2')
  await clock.settle()

  expect(beneath.asks).toHaveLength(picked + 1)
  expect(beneath.asks[picked]?.labels).toEqual(['a) Yes ★', 'b) Yes'])
  expect(choicesOf(shownLabel)).toEqual(['a'])
})

test('three replies that name no option end the round in an error naming the question and the answers given', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(reviewing((asked, index) => (index === 0 ? asked.labels[0] : 'nope')))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toContain('q2')
  expect(result.deny).toContain('{"id":"q1","choice":"b"}')
  expect(result.deny).not.toMatch(/cancelled/)
  expect(result.deny).not.toMatch(/unavailable/)
  expect(beneath.asks.filter(asked => asked.question === 'Which tag?')).toHaveLength(3)
})

test('two replies that name no option followed by a valid one answer the question', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(reviewing((asked, index) => (index === 0 ? asked.labels[0] : ['nope', 'still not', 'c'][index - 1])))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toBeUndefined()
  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"b"},{"id":"q2","choice":"c"}]}')
})

test('a round run in the dialog leaves nothing open, whether it was answered, dismissed or ended in an error', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(reviewing(asked => asked.labels[0]))
  expect(sentText(await ask($, ROUND, 'toolu_1'))).toBe(SENT_RECOMMENDED)
  await clock.settle()

  beneath.reply(reviewing(() => undefined))
  expect(sentText(await ask($, ROUND, 'toolu_2'))).toBe('{"cancelled":true,"answers":[]}')
  await clock.settle()

  beneath.reply(reviewing(() => 'nope'))
  expect((await ask($, ROUND, 'toolu_3')).deny).toContain('q1')
  await clock.settle()

  beneath.reply(reviewing(asked => asked.labels[0]))
  const last = await ask($, ROUND, 'toolu_4')
  expect(last.deny).toBeUndefined()
  expect(sentText(last)).toBe(SENT_RECOMMENDED)
})

test('the rows above the dialog hold one line each when the title or a label has line breaks', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const above: string[][] = []
  beneath.reply(async asked => {
    above.push(await drawnAbove($, asked))

    return asked.labels[0]
  })
  const broken: Round = {
    title: 'Release\n\nplan',
    questions: [{ id: 'q1', title: 'Which channel?', options: ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, label: `Channel\n${id.toUpperCase()}` })), recommended: 'd' }],
  }

  await ask($, broken)
  await clock.settle()

  const rows = above[0] ?? []
  expect(rows.length).toBeLessThanOrEqual(12)
  expect(rows.some(row => row.includes('\n'))).toBe(false)
  expect(rows).toContain('Release plan')
  expect(rows).toContain('a) Channel A')
})

const OFFER = { question: 'Accept all 2 recommended answers?', header: OFFER_HEADER, labels: ['Accept all 2 ★', REVIEW] }

test('a round of two questions that all carry a recommendation first offers to accept them, and accepting asks nothing more', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(asked => asked.labels[0])

  const result = await ask($, ROUND)
  await clock.settle()

  expect(beneath.asks).toEqual([OFFER])
  expect(sentText(result)).toBe(SENT_RECOMMENDED)
  expect(beneath.opens).toHaveLength(1)
})

test('reviewing the offer asks each question in turn and returns what was chosen', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(reviewing((asked, index) => (index === 0 ? 'a) Main' : asked.labels[0])))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(beneath.asks.map(asked => asked.question)).toEqual([OFFER.question, 'Which branch?', 'Which tag?'])
  expect(beneath.asks.map(asked => asked.header)).toEqual(['Recommended', '1 of 2', '2 of 2'])
  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"a"},{"id":"q2","choice":"a"}]}')
})

test('dismissing the offer returns a cancelled round with no answers and asks nothing more', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')

  const result = await ask($, ROUND)
  await clock.settle()

  expect(sentText(result)).toBe('{"cancelled":true,"answers":[]}')
  expect(beneath.asks).toEqual([OFFER])
  expect(beneath.opens).toHaveLength(1)
})

test('a typed reply that is one offer label, with or without spaces around it, answers the offer', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(() => '  Accept all 2 ★ ')
  const accepted = await ask($, ROUND, 'toolu_1')
  await clock.settle()

  expect(sentText(accepted)).toBe(SENT_RECOMMENDED)
  expect(beneath.asks).toHaveLength(1)

  beneath.reply(reviewing(asked => asked.labels[1] ?? asked.labels[0]))
  const reviewed = await ask($, ROUND, 'toolu_2')
  await clock.settle()
  expect(sentText(reviewed)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"a"},{"id":"q2","choice":"b"}]}')

  const beforeTyped = beneath.asks.length
  beneath.reply(asked => (asked.header === OFFER_HEADER ? ` ${REVIEW}  ` : 'b'))
  const typedReview = await ask($, ROUND, 'toolu_3')
  await clock.settle()

  expect(beneath.asks.length - beforeTyped).toBe(3)
  expect(choicesOf(typedReview)).toEqual(['b', 'b'])
})

test('three replies that are neither offer label end the round in an error naming the offer, never as cancelled', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const above: string[][] = []
  beneath.reply(async asked => {
    above.push(await drawnAbove($, asked))

    return 'yes'
  })

  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toMatch(/offer/i)
  expect(result.deny).not.toMatch(/cancelled/)
  expect(result.deny).not.toMatch(/unavailable/)
  expect(beneath.asks).toEqual([OFFER, OFFER, OFFER])
  expect(above[0]?.join('\n')).not.toMatch(/named no/i)
  expect(above[1]?.at(-1)).toBe('Pick one of the two labels: "yes" named neither choice')
})

test('two replies that are neither offer label followed by one that is answer the offer', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply((_, index) => ['yes', 'Accept', 'Accept all 2 ★'][index])

  const result = await ask($, ROUND)
  await clock.settle()

  expect(beneath.asks).toHaveLength(3)
  expect(sentText(result)).toBe(SENT_RECOMMENDED)
})

/** A round of `count` questions, each with a recommendation. */
const recommendedRound = (count: number, title?: string): Round => ({ ...(title === undefined ? {} : { title }), ...twoOptionsAsked(count) })

test('a round of ten questions that all carry a recommendation is offered with one row each and a notice, in at most twelve rows', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const above: string[][] = []
  beneath.reply(async (asked, index) => {
    above.push(await drawnAbove($, asked))

    return index === 0 ? 'maybe' : asked.labels[0]
  })

  const result = await ask($, recommendedRound(10, 'Release plan'))
  await clock.settle()

  expect(beneath.asks.map(asked => asked.question)).toEqual(['Accept all 10 recommended answers?', 'Accept all 10 recommended answers?'])
  expect(beneath.asks[0]?.labels).toEqual(['Accept all 10 ★', REVIEW])
  const rows = above[1] ?? []
  expect(rows).toHaveLength(12)
  expect(rows[0]).toBe('Release plan')
  expect(rows.slice(1, 11)).toEqual(Array.from({ length: 10 }, (_, index) => `${index + 1}. Question ${index + 1}? → Release`))
  expect(rows[11]).toBe('Pick one of the two labels: "maybe" na…')
  expect(choicesOf(result)).toEqual(Array(10).fill('b'))
})

test('a round of eleven questions, of one question, or of two where one has no recommendation asks no offer', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(asked => asked.labels[0])

  await ask($, recommendedRound(11), 'toolu_1')
  await clock.settle()
  expect(beneath.asks).toHaveLength(11)
  expect(beneath.asks[0]?.question).toBe('Question 1?')

  const before = beneath.asks.length
  await ask($, aloneRound(['a', 'b'], 'b'), 'toolu_2')
  await clock.settle()
  expect(beneath.asks.slice(before).map(asked => asked.question)).toEqual(['Pick'])

  const beforeOpen = beneath.asks.length
  await ask($, OPEN_ROUND, 'toolu_3')
  await clock.settle()
  expect(beneath.asks.slice(beforeOpen).map(asked => asked.question)).toEqual(['Which branch?', 'Which tag?'])
})

test('the rows above the offer list each question with its recommended label, for the offer only', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const other: Asked = { question: 'Another question?', header: 'Other', labels: ['Yes', 'No'] }
  const during: Record<string, string[]> = {}
  beneath.reply(async (asked, index) => {
    if (index === 0) {
      during.offer = await drawnAbove($, asked)
      during.other = await drawnAbove($, other)
      during.questionAsOffer = await drawnAbove($, { ...OFFER, question: 'Which branch?' })

      return REVIEW
    }
    during.question = await drawnAbove($, asked)
    during.offerAsQuestion = await drawnAbove($, OFFER)

    return asked.labels[0]
  })

  await ask($, ROUND)
  await clock.settle()

  expect(during.offer).toEqual(['Release plan', '1. Which branch? → Release', '2. Which tag? → Latest'])
  expect(during.other).toEqual([])
  expect(during.questionAsOffer).toEqual([])
  expect(during.question).toEqual(['Release plan'])
  expect(during.offerAsQuestion).toEqual([])
  expect(await drawnAbove($, OFFER)).toEqual([])
})

test('where the pane is drawn at once no offer is asked', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  expect(beneath.asks).toEqual([])
  await ui.unmount()
})

const LONG = 300

/**
 * The terminal columns of a row, right only for the characters these tests use.
 *
 * ASCII, arrows, ellipses, Devanagari letters and their spacing marks take one column, kana, kanji and emoji two, and the emoji variation selector none.
 * It is no width function for other text.
 */
const columnsOf = (row: string) =>
  [...row].reduce((total, character) => {
    const code = character.codePointAt(0) ?? 0
    if (code === 0xfe0f) return total

    return total + (code < 0x2500 ? 1 : 2)
  }, 0)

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

test('long text reaches the dialog whole, a typed whole label names its option, and every row above stays one line', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  const above: string[][] = []
  const typed = [REVIEW, LONG_OPTIONS[5]?.label, 'a']
  beneath.reply(async (asked, index) => {
    above.push(await drawnAbove($, asked))

    return typed[index]
  })

  const result = await ask($, LONG_ROUND)
  await clock.settle()

  const [offer, first, second] = beneath.asks
  expect(offer?.question).toBe('Accept all 2 recommended answers?')
  expect(first?.question).toBe(longText('first'))
  expect(first?.labels).toEqual(['d) ' + longText('option-d') + ' ★', ...['a', 'b', 'c'].map(id => `${id}) ${LONG_OPTIONS.find(option => option.id === id)?.label}`)])
  expect(second?.question).toBe(longText('second'))
  expect(second?.labels).toEqual([`a) ${longText('yes')} ★`, `b) ${longText('no')}`])
  expect(choicesOf(result)).toEqual(['f', 'a'])
  expect(above).toHaveLength(3)
  for (const rows of above) {
    expect(rows.length).toBeLessThanOrEqual(12)
    expect(rows.some(row => /[\r\n]/.test(row))).toBe(false)
  }
  const wholeRows = [
    { whole: [longText('round'), `1. ${longText('first')} → ${longText('option-d')}`, `2. ${longText('second')} → ${longText('yes')}`], columns: 159 },
    { whole: [longText('round'), ...LONG_OPTIONS.map(option => `${option.id}) ${option.label.replace(/\s+/g, ' ')}`)], columns: 39 },
  ]
  for (const [at, { whole, columns }] of wholeRows.entries()) {
    expect(above[at]?.length).toBe(whole.length)
    for (const [row, text] of whole.entries()) {
      const drawnRow = above[at]?.[row] ?? ''
      expect(columnsOf(drawnRow), `row ${row} of dialog ${at}`).toBe(columns)
      expect(drawnRow.endsWith('…') && text.startsWith(drawnRow.slice(0, -1)), `row ${row} of dialog ${at} starts as the text does`).toBe(true)
    }
  }
})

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

/** A round of one recommended question per title, each with the same two options. */
const titledRound = (titles: string[], title?: string): Round => ({
  ...(title === undefined ? {} : { title }),
  questions: titles.map((text, index) => ({ id: `q${index + 1}`, title: text, options: [{ id: 'a', label: 'Main' }, { id: 'b', label: 'Release' }], recommended: 'b' })),
})

/** The rows above each dialog of a round, empty where the engine refused them, as the person answers with `reply`. */
async function rowsAboveEach($: Engine, on: On, round: Round, reply: Reply) {
  const { beneath, clock } = await session(on, $, 'narrow')
  const above: string[][] = []
  beneath.reply(async (asked, index) => {
    above.push(await drawnAbove($, asked).catch(() => []))

    return reply(asked, index)
  })
  const result = await ask($, round)
  await clock.settle()

  return { above, result }
}

const wideTitles: Array<[string, (number: number) => string]> = [
  ['an emoji', number => `Ship it 🚀 to production for region ${number} now?`],
  ['Japanese text', number => `第${number}問 どのブランチを使いますか`],
  ['pictographs drawn with the emoji variation selector', number => `Deploy ${['⚠️', '❤️', '☀️', '✔️'][number % 4]} to production for region ${number} now and then report back`],
  ['symbols the engine draws wide though the width tables call them narrow', number => `Pick ☝ ✌ ☰ ⸺ 🏋 𝍠 for ${number} to production now and then report`],
  ['Devanagari spacing marks', number =>`सवाल ${number} किताब कितना समय लगता कारण कारखाना महल जानकारी बाकी माना`],
]

for (const [name, titleOf] of wideTitles) {
  test(`an offer of ten questions whose titles hold ${name} is drawn in twelve rows of at most 39 columns`, async ($, on) => {
    const round = titledRound(Array.from({ length: 10 }, (_, index) => titleOf(index + 1)), 'Release plan')

    const { above, result } = await rowsAboveEach($, on, round, (asked, index) => (index === 0 ? 'maybe' : asked.labels[0]))

    const rows = above[1] ?? []
    expect(rows).toHaveLength(12)
    for (const [index, row] of rows.entries()) expect(columnsOf(row), `row ${index}`).toBeLessThanOrEqual(39)
    expect(rows[1]?.startsWith('1. ')).toBe(true)
    expect(rows[10]?.startsWith('10. ')).toBe(true)
    expect(choicesOf(result)).toEqual(Array(10).fill('b'))
  })
}

const yRow = (mark: string) => `${mark}${'y'.repeat(600)}`
const channels = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, label: yRow(`${id} `) }))

const cutCases: Array<{ name: string; round: Round; reply: Reply; dialog: number; rows: number; columns: number }> = [
  {
    name: 'twelve rows',
    round: titledRound(Array.from({ length: 10 }, (_, index) => yRow(`question ${index + 1} `)), yRow('round ')),
    reply: (asked, index) => (index === 0 ? 'maybe' : asked.labels[0]),
    dialog: 1,
    rows: 12,
    columns: 39,
  },
  { name: 'seven rows', round: { title: yRow('round '), questions: [{ id: 'q1', title: 'Which?', options: channels }] }, reply: asked => asked.labels[0], dialog: 0, rows: 7, columns: 39 },
  { name: 'six rows', round: titledRound(Array.from({ length: 6 }, (_, index) => yRow(`question ${index + 1} `))), reply: asked => asked.labels[0], dialog: 0, rows: 6, columns: 79 },
  {
    name: 'three rows',
    round: titledRound([yRow('first '), yRow('second ')], yRow('round ')),
    reply: asked => asked.labels[0],
    dialog: 0,
    rows: 3,
    columns: 159,
  },
  {
    name: 'one row',
    round: { title: yRow('round '), questions: [{ id: 'q1', title: 'Which?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }] },
    reply: asked => asked.labels[0],
    dialog: 0,
    rows: 1,
    columns: 479,
  },
]

for (const { name, round, reply, dialog, rows, columns } of cutCases) {
  test(`a long row above the dialog is cut to exactly the columns its share of the twelve rows allows, at ${name}`, async ($, on) => {
    const { above } = await rowsAboveEach($, on, round, reply)

    const drawnRows = above[dialog] ?? []
    expect(drawnRows).toHaveLength(rows)
    for (const [index, row] of drawnRows.entries()) {
      expect(columnsOf(row), `row ${index}`).toBe(columns)
      expect(row.endsWith('…')).toBe(true)
    }
  })
}

test('a wide character is never split by the cut, a cut never leaves the row over, and a row that fits is left whole', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  let seen: string[] = []
  beneath.reply(async asked => {
    seen = await drawnAbove($, asked).catch(() => [])

    return asked.labels[0]
  })
  const sevenRows = (title: string): Round => ({ title, questions: [{ id: 'q1', title: 'Which channel?', options: ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, label: `Channel ${id}` })) }] })
  const variants: Array<[string, string]> = [
    [`x${'漢'.repeat(100)}`, `x${'漢'.repeat(18)}…`],
    [`xx${'漢'.repeat(100)}`, `xx${'漢'.repeat(18)}…`],
    [`${'漢'.repeat(19)}x`, `${'漢'.repeat(19)}x`],
    ['z'.repeat(39), 'z'.repeat(39)],
    ['z'.repeat(40), `${'z'.repeat(38)}…`],
    [`${'🚀'.repeat(30)}`, `${'🚀'.repeat(19)}…`],
    [`x${'❤️'.repeat(100)}`, `x${'❤️'.repeat(18)}…`],
    [`${'❤️'.repeat(100)}`, `${'❤️'.repeat(19)}…`],
  ]

  for (const [index, [title, expected]] of variants.entries()) {
    await ask($, sevenRows(title), `toolu_${index}`)
    await clock.settle()

    expect(seen[0], title).toBe(expected)
  }
})

for (const member of ['toString', 'constructor', '__proto__']) {
  test(`a typed ${member} is no choice of the offer: it asks again with a notice`, async ($, on) => {
    const { above, result } = await rowsAboveEach($, on, ROUND, (_, index) => [member, 'Accept all 2 ★'][index])

    expect(sentText(result)).toBe(SENT_RECOMMENDED)
    expect(above).toHaveLength(2)
    expect(above[1]?.at(-1)).toBe(`Pick one of the two labels: "${member}" named neither choice`)
  })
}

test('three typed names of inherited object members end the round in an error naming the offer, never as cancelled', async ($, on) => {
  const { above, result } = await rowsAboveEach($, on, ROUND, (_, index) => ['toString', 'constructor', '__proto__'][index])

  expect(above).toHaveLength(3)
  expect(result.deny).toMatch(/offer/i)
  expect(result.deny).not.toMatch(/cancelled/)
})

test('a typed review label with spaces around it reviews the questions one by one', async ($, on) => {
  const { above, result } = await rowsAboveEach($, on, ROUND, asked => (asked.header === OFFER_HEADER ? ` ${REVIEW} ` : asked.labels[1]))

  expect(above).toHaveLength(3)
  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"a"},{"id":"q2","choice":"b"}]}')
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

/** The pane as the engine draws it at a body width, with or without the keyboard. */
const drawnAt = ($: Engine, bodyColumns: number, isFocused = true) => $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns, isFocused } })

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

test('both opens of a round ask for 120 body columns beside the rows, and a pane left undrawn still runs the dialog', async ($, on) => {
  const drawnSession = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await drawnSession.clock.settle()
  expect(drawnSession.beneath.opens.map(open => open.columns)).toEqual([120, 120])
  expect(drawnSession.beneath.opens.every(open => open.rows !== undefined)).toBe(true)
  drawnSession.beneath.endBy('person')
  await answer
})

test('a round whose pane is left undrawn asks for the columns once and is answered in the dialog', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(asked => asked.labels[0])
  const result = ask($, ROUND)
  await clock.settle()
  const answered = await result

  expect(beneath.opens[0]?.columns).toBe(120)
  expect(beneath.asks.length).toBeGreaterThan(0)
  expect(sentText(answered)).toContain('"cancelled":false')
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
