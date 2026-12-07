import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { ClientKeyEvent, On, PaneCloseInput, PaneOpenArgs, RegisteredToolSpec, RenderSurface, UiOpenResult } from 'claude-code'

import { acceptedAnswers, givenAnswers, roundSchema, selectedChoice } from '../core/round'
import type { Question, Round } from '../core/round'
import { keyAction, paneKeyAction, startPending, step } from '../hooks/pane'
import type { PaneAction } from '../hooks/pane'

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
type Store = { leave: (round: Round, callId: string) => void; writes: unknown[]; shownLeft: () => number }

/** Stands in the store a reload keeps: reads show the left round, where none is held, until the mod first writes, and every write is noted. */
function reachStore(on: On): Store {
  let left: unknown
  let shown = 0
  const store: Store = { leave: () => undefined, writes: [], shownLeft: () => shown }
  store.leave = (round, callId) => {
    left = { shape: 'pending-1', value: { current: startPending(round, callId) } }
  }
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

const optionLabels = async (ui: Pane) => (await ui.findAll({ type: 'Button' })).filter(button => button.key?.startsWith('option-')).map(button => button.text)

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
  await ui.press({ key: 'accept' })
  await ui.press({ key: 'option-0' })
  await ui.press({ key: 'accept' })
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
  await ui.press({ key: 'accept' })
  await ui.press({ key: 'option-0' })
  await ui.press({ key: 'accept' })
  await ui.press({ key: 'send' })

  expect(sentText(await answer)).toBe('{"cancelled":false,"answers":[{"id":"1","choice":"2"},{"id":"a b","choice":"x y"}]}')
  await ui.unmount()
})

test('paging back from the first page stays on it, and forward from the last page reaches the summary', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'back' })
  expect(await shown(ui)).toMatch(/question 1 of 2/i)
  await ui.press({ key: 'forward' })
  expect(await shown(ui)).toMatch(/question 2 of 2/i)
  await ui.press({ key: 'forward' })
  expect(await shown(ui)).toMatch(/summary/i)
  await ui.press({ key: 'back' })
  expect(await shown(ui)).toMatch(/question 2 of 2/i)
  beneath.endBy('person')
  await answer
  await ui.unmount()
})

test('each page shows its question and options with the recommendation preselected and starred', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await drawn($)

  expect(await shown(ui)).toContain('Which branch?')
  const first = await optionLabels(ui)
  expect(first).toHaveLength(2)
  expect(first[0]).toContain('Main')
  expect(first[0]).not.toContain('★')
  expect(first[0]).toContain('○')
  expect(first[1]).toContain('Release')
  expect(first[1]).toContain('★')
  expect(first[1]).toContain('●')

  await ui.press({ key: 'accept' })
  expect(await shown(ui)).toContain('Which tag?')
  const second = await optionLabels(ui)
  expect(second.some(label => label.includes('●') || label.includes('★'))).toBe(false)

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
  expect(await shown(ui)).toMatch(/summary/i)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('a question with no recommendation and no choice blocks sending until it is answered', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, OPEN_ROUND)
  await clock.settle()
  const ui = await drawn($)

  await enter(ui)
  await enter(ui)
  const summary = await shown(ui)
  expect(summary).toMatch(/summary/i)
  expect(summary).toContain('Which tag?')
  expect(summary).toMatch(/needs an answer/i)

  await enter(ui)
  expect(beneath.closes).toHaveLength(0)
  expect(await shown(ui)).toMatch(/summary/i)

  await ui.press({ key: 'back' })
  await ui.press({ key: 'option-0' })
  await enter(ui)
  expect(await shown(ui)).not.toMatch(/needs an answer/i)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('the summary lists every answer and marks pages never opened, and sending counts their recommendation', async ($, on) => {
  const { clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'summary' })
  const summary = await shown(ui)
  expect(summary).toContain('Which branch?')
  expect(summary).toContain('Release')
  expect(summary).toContain('Which tag?')
  expect(summary).toContain('Latest')
  expect(summary).toMatch(/Which tag\?.*not opened/)
  expect(summary).not.toMatch(/Which branch\?.*not opened/)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('a page shown but not accepted stays marked as a standing recommendation on the summary', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'accept' })
  await ui.press({ key: 'forward' })
  const summary = await shown(ui)
  expect(summary).toMatch(/Which branch\?.*Release(?!.*recommended)/)
  expect(summary).toMatch(/Which tag\?.*Latest.*\(recommended\)/)
  expect(summary).not.toMatch(/not opened/)
  beneath.endBy('person')
  await answer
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

test('a choice made on a page counts as given when the pane is closed on that page', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'forward' })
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

  expect(beneath.tools).toHaveLength(1)
  expect(tool?.isDeferred).toBe(false)
  expect(tool?.inputSchema).toEqual(roundSchema)
  const description = tool?.description ?? ''
  expect(description.length).toBeLessThanOrEqual(1500)
  for (const word of ['id', '2 to 6', 'recommended', 'cancelled', 'answers', 'choice']) expect(description).toContain(word)
  expect(description).not.toContain('/question')
  expect(description).toContain('question by question')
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

test('the up and down actions choose an option and stop at the first and the last', () => {
  const round: Round = {
    questions: [
      { id: 'q1', title: 'Pick', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }] },
      { id: 'q2', title: 'Pick again', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], recommended: 'b' },
    ],
  }
  const choiceOf = (pending: ReturnType<typeof startPending>, id: string) => pending.given.find(answer => answer.id === id)?.choice
  let pending = startPending(round, 'toolu_1')

  expect(choiceOf(pending, 'q1')).toBeUndefined()
  pending = step(pending, 'previous-option')
  expect(choiceOf(pending, 'q1')).toBe('c')
  pending = step(pending, 'previous-option')
  pending = step(pending, 'previous-option')
  pending = step(pending, 'previous-option')
  expect(choiceOf(pending, 'q1')).toBe('a')
  pending = step(pending, 'next-option')
  pending = step(pending, 'next-option')
  pending = step(pending, 'next-option')
  pending = step(pending, 'next-option')
  expect(choiceOf(pending, 'q1')).toBe('c')

  pending = step(pending, 'accept')
  expect(pending.page).toBe(1)
  expect(choiceOf(pending, 'q2')).toBeUndefined()
  expect(selectedChoice(round.questions[1] as Question, pending.given)).toBe('b')
  pending = step(pending, 'next-option')
  expect(choiceOf(pending, 'q2')).toBeUndefined()
  pending = step(pending, 'previous-option')
  expect(choiceOf(pending, 'q2')).toBe('a')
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

test('a move that leaves the selection where it was records nothing, and a move that changes it records the new option', () => {
  const givenAfter = (round: Round, keys: string[]) => {
    const pending = pressed(round, keys.map(key => ({ key })))

    return givenAnswers(pending.round, pending.given)
  }

  expect(givenAfter(aloneRound(['a', 'b'], 'b'), ['down']), 'down on the last option that is the recommendation').toEqual([])
  expect(givenAfter(aloneRound(['a', 'b'], 'a'), ['up']), 'up on the first option that is the recommendation').toEqual([])
  expect(givenAfter(aloneRound(['a', 'b', 'c'], 'a'), ['down']), 'down from a recommendation that is not last').toEqual([{ id: 'q1', choice: 'b' }])
  expect(givenAfter(aloneRound(['a', 'b', 'c']), ['down']), 'down with nothing chosen').toEqual([{ id: 'q1', choice: 'a' }])
  expect(givenAfter(aloneRound(['a', 'b', 'c']), ['up']), 'up with nothing chosen').toEqual([{ id: 'q1', choice: 'c' }])
  expect(givenAfter(aloneRound(['a', 'b']), ['up', 'down', 'down']), 'down past the last option once chosen').toEqual([{ id: 'q1', choice: 'b' }])
})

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

test('a narrow terminal asks the native dialog once per question in order and returns the recommended options', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(asked => asked.labels[0])

  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toBeUndefined()
  expect(sentText(result)).toBe(SENT_RECOMMENDED)
  expect(beneath.asks.map(asked => asked.question)).toEqual(['Which branch?', 'Which tag?'])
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
  beneath.reply((asked, index) => (index === 0 ? 'a) Main' : asked.labels[0]))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"a"},{"id":"q2","choice":"a"}]}')
})

test('dismissing the dialog on a later question returns a cancelled round with the answers given before it', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply((asked, index) => (index === 0 ? asked.labels[0] : undefined))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toBeUndefined()
  expect(sentText(result)).toBe('{"cancelled":true,"answers":[{"id":"q1","choice":"b"}]}')
  expect(beneath.asks).toHaveLength(2)
})

test('dismissing the first dialog returns a cancelled round with no answers', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')

  const result = await ask($, ROUND)
  await clock.settle()

  expect(sentText(result)).toBe('{"cancelled":true,"answers":[]}')
  expect(beneath.asks).toHaveLength(1)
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
  expect(seenAbove[1]?.join('\n')).toMatch(/whatever.*no option/i)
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
  beneath.reply((_, index) => typed[index])

  const result = await ask($, twoOptionsAsked(typed.length))
  await clock.settle()

  expect(choicesOf(result)).toEqual(['a', 'a', 'a', 'a', 'a'])
  expect(beneath.asks).toHaveLength(typed.length)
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
  beneath.reply((asked, index) => (index === 0 ? asked.labels[0] : 'nope'))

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
  beneath.reply((asked, index) => (index === 0 ? asked.labels[0] : ['nope', 'still not', 'c'][index - 1]))

  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toBeUndefined()
  expect(sentText(result)).toBe('{"cancelled":false,"answers":[{"id":"q1","choice":"b"},{"id":"q2","choice":"c"}]}')
})

test('a round run in the dialog leaves nothing open, whether it was answered, dismissed or ended in an error', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'narrow')
  beneath.reply(asked => asked.labels[0])
  expect(sentText(await ask($, ROUND, 'toolu_1'))).toBe(SENT_RECOMMENDED)
  await clock.settle()

  beneath.reply(() => undefined)
  expect(sentText(await ask($, ROUND, 'toolu_2'))).toBe('{"cancelled":true,"answers":[]}')
  await clock.settle()

  beneath.reply(() => 'nope')
  expect((await ask($, ROUND, 'toolu_3')).deny).toContain('q1')
  await clock.settle()

  beneath.reply(asked => asked.labels[0])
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
