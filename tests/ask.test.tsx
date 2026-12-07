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
const READY = 'question round ready: /question'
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

type Seat = 'drawn' | 'undrawn' | 'absent'

type Seen = {
  opens: PaneOpenArgs[]
  closes: PaneCloseInput[]
  toasts: string[]
  statuses: Array<string | undefined>
  tools: RegisteredToolSpec[]
  commands: string[]
}

/** The engine beneath the mod: it places, keeps undrawn or refuses a pane, and ends a wait when the pane closes. */
type Beneath = Seen & { endBy: (kind: 'person' | 'unload') => void; vanish: () => void }

function standIn(on: On, seat: Seat, refusal?: string, surfaces: readonly RenderSurface[] = ['terminal']): Beneath {
  const seen: Seen = { opens: [], closes: [], toasts: [], statuses: [], tools: [], commands: [] }
  let isPlaced = seat === 'drawn'
  let isOpen = false
  let end: ((result: UiOpenResult) => void) | undefined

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
    if (seat === 'absent') return { value: { isPlaced: false, reason: 'no-surface: nothing draws' } }
    isOpen = true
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

const QUESTION = { command: 'question', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 100 } } as const

const SENT_RECOMMENDED = '{"cancelled":false,"answers":[{"id":"q1","choice":"b"},{"id":"q2","choice":"a"}]}'

const ask = ($: Engine, round: object, id = 'toolu_1') => $.tool.run({ tool: TOOL, tool_use_id: id, ...round })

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

  expect(beneath.opens).toHaveLength(1)
  expect(beneath.opens[0]).toMatchObject({ id: PANE_ID, title: 'Release plan', wait: true })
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
  expect(beneath.opens).toHaveLength(1)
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
  expect(beneath.opens).toHaveLength(2)
})

test('a pane that waits undrawn shows the toast and status, and /question opens it', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'undrawn')
  const answer = ask($, ROUND)
  await clock.settle()

  expect(beneath.toasts).toEqual([READY])
  expect(beneath.statuses).toEqual([READY])

  const command = await $.command.run(QUESTION)
  expect(command.text).not.toBe('no question round is waiting')
  expect(beneath.opens).toHaveLength(2)
  expect(beneath.opens[1]?.wait).toBeUndefined()
  expect(beneath.opens[1]).toMatchObject({ id: PANE_ID, focus: true })
  expect(beneath.statuses.at(-1)).toBeUndefined()

  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)
  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('a round that ends while its pane waits undrawn clears the status', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'undrawn')
  const answer = ask($, ROUND)
  await clock.settle()
  expect(beneath.statuses).toEqual([READY])

  beneath.endBy('unload')

  expect(sentText(await answer)).toBe('{"cancelled":true,"answers":[]}')
  expect(beneath.statuses.at(-1)).toBeUndefined()
})

test('a drawn pane shows no toast and no status', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'drawn')
  const answer = ask($, ROUND)
  await clock.settle()
  beneath.endBy('person')
  await answer

  expect(beneath.toasts).toEqual([])
  expect(beneath.statuses.filter(status => status !== undefined)).toEqual([])
})

test('/question with no round waiting says so and opens nothing', async ($, on) => {
  const { beneath } = await session(on, $, 'drawn')
  const command = await $.command.run(QUESTION)

  expect(command.text).toBe('no question round is waiting')
  expect(beneath.opens).toHaveLength(0)
})

test('where no surface places panes the tool returns the unavailable error and leaves no round open', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'absent')
  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toBe(UNAVAILABLE)
  expect(beneath.statuses.at(-1)).toBeUndefined()

  const again = await ask($, ROUND, 'toolu_2')
  expect(again.deny).toBe(UNAVAILABLE)
})

test('a refused open returns the unavailable error', async ($, on) => {
  const { clock } = await session(on, $, 'drawn', 'no surface has attached')
  const result = await ask($, ROUND)
  await clock.settle()

  expect(result.deny).toBe(UNAVAILABLE)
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
  expect(beneath.commands).toEqual(['question'])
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
  expect(beneath.opens).toHaveLength(1)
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
  expect(beneath.opens).toHaveLength(1)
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

  expect(beneath.opens).toHaveLength(1)
  expect((await second).deny).toMatch(/already open/)
  beneath.endBy('person')
  expect(sentText(await first)).toBe('{"cancelled":true,"answers":[]}')
})

test('an answer given before the pane drops off the list still reaches the model', async ($, on) => {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  const answer = ask($, ROUND, 'toolu_1')
  await clock.settle()
  const ui = await drawn($)
  await enter(ui)
  beneath.vanish()

  const command = await $.command.run(QUESTION)

  expect(command.text).not.toBe('no question round is waiting')
  expect(store.writes).not.toContainEqual({})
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

test('/question with only a stored round that no call waits on says none is waiting, opens nothing, and releases it', async ($, on) => {
  const { beneath, clock, store } = await session(on, $, 'drawn')
  store.leave(ROUND, 'toolu_dead')
  await clock.settle()

  const command = await $.command.run(QUESTION)

  expect(command.text).toBe('no question round is waiting')
  expect(beneath.opens).toHaveLength(0)
  expect(store.writes).toEqual([{}])
  expect(store.shownLeft()).toBeGreaterThan(0)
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
  expect(beneath.opens).toHaveLength(1)
  const ui = await drawn($)
  await enter(ui)
  await enter(ui)
  await enter(ui)

  expect(sentText(await answer)).toBe(SENT_RECOMMENDED)
  await ui.unmount()
})

test('the ready status clears once the waiting pane is drawn, without /question', async ($, on) => {
  const { beneath, clock } = await session(on, $, 'undrawn')
  const answer = ask($, ROUND)
  await clock.settle()
  expect(beneath.statuses).toEqual([READY])

  const ui = await drawn($)
  expect(beneath.statuses).toEqual([READY, undefined])
  await enter(ui)
  expect(await shown(ui)).toMatch(/question 2 of 2/i)
  expect(beneath.statuses).toEqual([READY, undefined])

  beneath.endBy('person')
  await answer
  await ui.unmount()
})
