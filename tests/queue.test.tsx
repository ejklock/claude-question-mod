import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { ClientKeyEvent, CommandSpec, On, PaneCloseInput, PaneOpenArgs, PromptSubmitInput, RegisteredToolSpec, RenderSurface } from 'claude-code'

import { answerTyped, dismiss, dismissalText, keptQueue, parsePending, parseQueue, pendingText, pick, recordAnswer, restoreQuestion, unrecordAnswer } from '../core/queue'
import { NO_SPINE } from '../hooks/look'
import { QUEUE_KEYS, answerKey, cursorAfterPick, fieldHasKeys, isAnswerKey, moveCursor, pendingTool, queueKeyAction, queueTool, underCursor } from '../hooks/queue'

const PLUGIN = 'question-round'
const ASK_PANE_ID = 'question-round'
const PENDING_PANE_ID = 'question-pending'
const QUEUE = 'mcp__question-round__queue'
const ASK = 'mcp__question-round__ask'

const MOST_OPEN = 20

const pane = (requestId: string) =>
  ({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'Pane',
    requestId,
    props: {
      title: 'Pane',
      isFocused: false,
      bodyColumns: 80,
      placement: 'inline',
      scroll: { offset: 0, bodyRows: 20 },
      view: {},
    },
  }) as const

/** What the engine beneath refuses, set by a test before the step it should fail: an open that rejects, a prompt it drops or one it rejects. */
type Refusals = { open?: string; close?: string; submit?: { drop: string } | { reject: string }; undrawn?: true; unplaced?: true; undrawnPane?: string }

type Seen = {
  refuse: Refusals
  opens: PaneOpenArgs[]
  closes: PaneCloseInput[]
  toasts: string[]
  prompts: PromptSubmitInput[]
  tools: RegisteredToolSpec[]
  commands: CommandSpec[]
  /** What the mod pinned as its status line, in order; `undefined` is the line cleared. */
  statuses: Array<string | undefined>
  /** Every open and close of a pane in the order they came, as `open <id>` and `close <id>`. */
  panes: string[]
  /** Closes a pane as the person does: no call of the mod, only the end of the wait on it. */
  closeByPerson: (id: string) => void
}

/** The panes the engine beneath holds open, and the calls of the mod that wait on one. */
type Held = { ids: Set<string>; waiting: Map<string, () => void> }

/** Closes a pane in the engine beneath and ends the wait on it. */
function shut(held: Held, id: string) {
  held.ids.delete(id)
  held.waiting.get(id)?.()
  held.waiting.delete(id)
}

/** The panes, the commands and the tools the mod registers, the surfaces and the toasts of the engine beneath. */
function serveSession(on: On, seen: Seen, surfaces: readonly RenderSurface[]) {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => {
    seen.tools.push(e)

    return { value: { tool: `mcp__${PLUGIN}__${e.name}` } }
  })
  on('command.register', (_, e) => {
    seen.commands.push(e)

    return { value: { command: e.name } }
  })
  // What the engine prints for a command no hook serves.
  on('command.run', () => ({ text: 'no hook served the command' }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('ui.toast', (_, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.status', (_, e) => {
    seen.statuses.push(e.text)

    return { value: undefined }
  })
}

/** The pane the engine beneath serves: it lists, opens and closes them, and notes each call. */
function servePanes(on: On, seen: Seen, held: Held) {
  // While the engine leaves the pane of a round undrawn (a terminal below the width an unasked pane is drawn at), the pending pane is still drawn.
  const isDrawn = (id: string) => seen.refuse.undrawn === undefined || id === PENDING_PANE_ID
  // A pane listed undrawn is one an open the person did not ask for left below the width it is drawn at; the open the person asks for places it.
  const isListedDrawn = (id: string) => seen.refuse.undrawnPane !== id && isDrawn(id)
  on('ui.panes', () => ({ value: [...held.ids].map(id => ({ id, title: 'Pane', isShown: isListedDrawn(id), isFocused: false, isPlaced: isListedDrawn(id) })) }))
  on('ui.open', (_, e) => {
    seen.opens.push(e)
    seen.panes.push(`open ${e.id}`)
    if (seen.refuse.open !== undefined) throw new Error(seen.refuse.open)
    held.ids.add(e.id)
    if (seen.refuse.unplaced !== undefined) return { value: { isPlaced: false, reason: 'no surface is attached' } }
    if (!isDrawn(e.id)) return { value: { isPlaced: false, reason: 'unasked below the width a pane is drawn at' } }
    if (e.wait === undefined) return { value: { isPlaced: true } }

    return new Promise(resolve => {
      held.waiting.set(e.id, () => resolve({ value: { isPlaced: true, origin: { kind: 'plugin' } } }))
    })
  })
  on('ui.close', (_, e) => {
    seen.closes.push(e)
    seen.panes.push(`close ${e.id}`)
    if (seen.refuse.close !== undefined) throw new Error(seen.refuse.close)
    shut(held, e.id)

    return { value: undefined }
  })
}

/** The prompts the mod submits: answering without `next` lets nothing enter the session, so no turn runs. */
function servePrompts(on: On, seen: Seen) {
  on('prompt.submit', (_, e) => {
    seen.prompts.push(e)
    const { submit } = seen.refuse
    if (submit !== undefined && 'reject' in submit) throw new Error(submit.reject)
    if (submit !== undefined) return { drop: submit.drop }

    return { text: e.text }
  })
}

/** The engine beneath the mod: it places every pane, ends a wait when its pane closes, and notes the prompts the mod submits without running a turn. */
function standIn(on: On, surfaces: readonly RenderSurface[] = ['terminal']): Seen {
  const held: Held = { ids: new Set(), waiting: new Map() }
  const seen: Seen = { refuse: {}, opens: [], closes: [], toasts: [], prompts: [], tools: [], commands: [], statuses: [], panes: [], closeByPerson: id => shut(held, id) }
  serveSession(on, seen, surfaces)
  servePanes(on, seen, held)
  servePrompts(on, seen)

  return seen
}

/** Loads the mod in a session on the terminal. */
async function session(on: On, $: Engine, surfaces?: readonly RenderSurface[]) {
  const seen = standIn(on, surfaces)
  const clock = mock.clock(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  return { seen, clock }
}

const option = (id: string) => ({ id, label: `Option ${id}` })

/** One question with options `a` and `b`, and the title `Title <id>`; `extra` replaces or adds fields. */
const question = (id: string, extra: object = {}) => ({ id, title: `Title ${id}`, options: [option('a'), option('b')], ...extra })

const questions = (count: number) => Array.from({ length: count }, (_, index) => question(`q${index}`))

/** Calls `queue` as the model does; the input may be malformed on purpose, and its own `questions` replace the empty list that types the call. */
const queue = ($: Engine, input: object, id = 'toolu_q') => $.tool.run({ tool: QUEUE, tool_use_id: id, questions: [], ...input })

const ask = ($: Engine, input: object, id = 'toolu_a') => $.tool.run({ tool: ASK, tool_use_id: id, questions: [], ...input })

const sentText = (result: Awaited<ReturnType<typeof queue>>) => {
  const blocks = 'content' in result && result.content !== undefined ? result.content : []

  return blocks.map(block => (block.type === 'text' ? block.text : '')).join('')
}

const drawn = ($: Engine) => $.ui.mount(pane(PENDING_PANE_ID))

type Drawn = Awaited<ReturnType<typeof drawn>>

/** The question titles the pane lists, in order: the bold text, which is neither the header's (in a color) nor the focus hint's (inverse). */
const titlesOf = async (ui: Drawn) =>
  (await ui.findAll({ type: 'Text' })).filter(text => text.props['bold'] === true && text.props['color'] === undefined && text.props['inverse'] === undefined).map(text => text.text)

const DISMISS = 'Dismiss'

const isDismiss = (button: { props: Record<string, unknown> }) => button.props['label'] === DISMISS

/** The labels of the option buttons, in order; the Dismiss buttons are left out. */
const labelsOf = async (ui: Drawn) => (await ui.findAll({ type: 'Button' })).filter(button => !isDismiss(button)).map(button => String(button.props['label']))

const pushed = (id: string, choice: string) => JSON.stringify({ pending_answer: { id, choice } })

test('queue returns the ids at once in call order, without any press, and opens the pending pane unfocused and without waiting', async ($, on) => {
  const { seen, clock } = await session(on, $)
  const result = await queue($, { questions: [question('first'), question('second')] })
  await clock.settle()

  expect(sentText(result)).toBe('{"queued":["first","second"]}')
  expect(seen.opens).toHaveLength(1)
  expect(seen.opens[0]).toMatchObject({ id: PENDING_PANE_ID })
  expect(seen.opens[0]?.focus).toBeUndefined()
  expect(seen.opens[0]?.wait).toBeUndefined()
  expect(seen.prompts).toHaveLength(0)
})

test('queue is registered beside ask', async ($, on) => {
  const { seen } = await session(on, $)

  expect(seen.tools.map(tool => tool.name).sort()).toEqual(['ask', 'pending', 'queue'])
})

test('twenty open questions after the call are accepted, a twenty-first is refused naming questions and the limit, and nothing is stored', async ($, on) => {
  const { seen, clock } = await session(on, $)

  const accepted = await queue($, { questions: questions(MOST_OPEN) })
  await clock.settle()

  expect(sentText(accepted)).toBe(JSON.stringify({ queued: questions(MOST_OPEN).map(each => each.id) }))
  const opensBefore = seen.opens.length

  const refused = await queue($, { questions: [question('one-too-many')] })
  await clock.settle()

  expect(refused.deny).toContain('questions')
  expect(refused.deny).toContain(String(MOST_OPEN))
  expect(seen.opens).toHaveLength(opensBefore)
  const ui = await drawn($)
  expect(await titlesOf(ui)).toHaveLength(MOST_OPEN)
  await ui.unmount()
})

test('twenty-one questions in one call are refused and open no pane', async ($, on) => {
  const { seen, clock } = await session(on, $)
  const refused = await queue($, { questions: questions(MOST_OPEN + 1) })
  await clock.settle()

  expect(refused.deny).toContain('questions')
  expect(refused.deny).toContain(String(MOST_OPEN))
  expect(seen.opens).toHaveLength(0)
})

test('an id already open is refused naming the question that repeats it, and the queue stays as it was', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('taken')] })
  await clock.settle()
  const opensBefore = seen.opens.length

  const refused = await queue($, { questions: [question('fresh'), question('taken')] })
  await clock.settle()

  expect(refused.deny).toContain('questions[1].id')
  expect(seen.opens).toHaveLength(opensBefore)
  const ui = await drawn($)
  expect(await titlesOf(ui)).toEqual(['Title taken'])
  await ui.unmount()
})

test('two equal ids in one call are refused naming the second', async ($, on) => {
  const { clock } = await session(on, $)
  const refused = await queue($, { questions: [question('same'), question('other'), question('same')] })
  await clock.settle()

  expect(refused.deny).toContain('questions[2].id')
})

test('an id that was open and has been answered is accepted again', async ($, on) => {
  const { clock } = await session(on, $)
  await queue($, { questions: [question('again'), question('stay')] })
  await clock.settle()
  const ui = await drawn($)
  await ui.press({ key: 'pick-0-0' })
  await clock.settle()

  const again = await queue($, { questions: [question('again')] }, 'toolu_q2')
  await clock.settle()

  expect(sentText(again)).toBe('{"queued":["again"]}')
  expect(await titlesOf(ui)).toEqual(['Title stay', 'Title again'])
  await ui.unmount()
})

test('an invalid question is refused naming its field and opens no pane', async ($, on) => {
  const { seen, clock } = await session(on, $)
  const bad: Array<[string, object, string]> = [
    ['one option', { questions: [question('q', { options: [option('a')] })] }, 'questions[0].options'],
    ['recommended naming no option', { questions: [question('q', { recommended: 'z' })] }, 'questions[0].recommended'],
    ['duplicate option id', { questions: [question('q', { options: [option('a'), option('a')] })] }, 'questions[0].options[1].id'],
    ['missing title', { questions: [{ id: 'q', options: [option('a'), option('b')] }] }, 'questions[0].title'],
    ['no questions', { questions: [] }, 'questions'],
  ]

  for (const [name, input, field] of bad) {
    const result = await queue($, input)
    await clock.settle()

    expect(result.deny, name).toContain(field)
  }
  expect(seen.opens).toHaveLength(0)
})

test('queue returns where no terminal draws the pane, and draws none', async ($, on) => {
  const { seen, clock } = await session(on, $, ['desktop'])
  const result = await queue($, { questions: [question('q')] })
  await clock.settle()

  expect(sentText(result)).toBe('{"queued":["q"]}')
  expect(seen.opens).toHaveLength(0)
})

test('picking an option pushes one framed prompt with the JSON answer and drops that question, the others stay in order', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('first'), question('second'), question('third')] })
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'pick-1-1' })
  await clock.settle()

  expect(seen.prompts).toHaveLength(1)
  expect(seen.prompts[0]?.text).toBe(pushed('second', 'b'))
  expect(seen.prompts[0]?.origin).toMatchObject({ kind: 'plugin', name: PLUGIN })
  expect(seen.prompts[0]?.origin).not.toHaveProperty('asUser')
  expect(await titlesOf(ui)).toEqual(['Title first', 'Title third'])
  expect(seen.closes).toHaveLength(0)
  expect(seen.toasts).toEqual([])
  await ui.unmount()
})

test('the prompt asks to enter the running turn and not to wait for idle', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('only')] })
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'pick-0-0' })
  await clock.settle()

  expect(seen.prompts).toHaveLength(1)
  expect(seen.prompts[0]).toMatchObject({ text: pushed('only', 'a'), wait: false })
  await ui.unmount()
})

test('picking the last open question pushes one prompt and closes the pane', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('one'), question('two')] })
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'pick-0-0' })
  await clock.settle()
  expect(seen.closes).toHaveLength(0)
  await ui.press({ key: 'pick-0-1' })
  await clock.settle()

  expect(seen.prompts.map(prompt => prompt.text)).toEqual([pushed('one', 'a'), pushed('two', 'b')])
  expect(seen.closes).toEqual([expect.objectContaining({ id: PENDING_PANE_ID })])
  await ui.unmount()
})

test('ids with spaces or digits come back verbatim in the pushed text', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, {
    questions: [
      { id: '1', title: 'First', options: [{ id: '01', label: 'Zero one' }, { id: '2', label: 'Two' }] },
      { id: 'a b', title: 'Second', options: [{ id: 'x y', label: 'X Y' }, { id: ' z ', label: 'Z' }] },
    ],
  })
  await clock.settle()
  const ui = await drawn($)

  await ui.press({ key: 'pick-0-1' })
  await ui.press({ key: 'pick-0-0' })
  await clock.settle()

  expect(seen.prompts.map(prompt => prompt.text)).toEqual(['{"pending_answer":{"id":"1","choice":"2"}}', '{"pending_answer":{"id":"a b","choice":"x y"}}'])
  await ui.unmount()
})

test('the recommended option is drawn preselected and named, and nothing is pushed until a press', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('with', { recommended: 'b' }), question('without')] })
  await clock.settle()
  const ui = await drawn($)

  expect(await labelsOf(ui)).toEqual(['○ Option a', '● Option b', '○ Option a', '○ Option b'])
  expect((await ui.findAll({ type: 'Text' })).filter(text => text.text === 'recommended')).toHaveLength(1)
  expect(seen.prompts).toHaveLength(0)
  await ui.unmount()
})

test('a prompt the engine drops puts the question back in its place, draws it again and tells the owner why', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('first'), question('second'), question('third')] })
  await clock.settle()
  const ui = await drawn($)
  seen.refuse.submit = { drop: 'blocked' }

  await ui.press({ key: 'pick-1-1' })
  await clock.settle()

  expect(seen.prompts).toHaveLength(1)
  expect(seen.toasts).toHaveLength(1)
  expect(seen.toasts[0]).toContain('second')
  expect(seen.toasts[0]).toContain('blocked')
  expect(await titlesOf(ui)).toEqual(['Title first', 'Title second', 'Title third'])
  await ui.unmount()
})

test('a prompt the engine rejects puts the question back in its place, draws it again and tells the owner why', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('first'), question('second')] })
  await clock.settle()
  const ui = await drawn($)
  seen.refuse.submit = { reject: 'engine down' }

  await ui.press({ key: 'pick-0-0' })
  await clock.settle()

  expect(seen.toasts).toHaveLength(1)
  expect(seen.toasts[0]).toContain('first')
  // The reason is the engine's own text for the rejected submission.
  expect(seen.toasts[0]).toContain('prompt.submit')
  expect(await titlesOf(ui)).toEqual(['Title first', 'Title second'])
  await ui.unmount()
})

test('a refused answer to the last open question reopens the pane that its pick had closed', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('only')] })
  await clock.settle()
  const ui = await drawn($)
  seen.refuse.submit = { drop: 'blocked' }

  await ui.press({ key: 'pick-0-1' })
  await clock.settle()

  expect(seen.closes).toEqual([expect.objectContaining({ id: PENDING_PANE_ID })])
  expect(seen.opens).toHaveLength(2)
  expect(seen.opens[1]).toMatchObject({ id: PENDING_PANE_ID })
  expect(seen.opens[1]?.focus).toBeUndefined()
  expect(seen.opens[1]?.wait).toBeUndefined()
  expect(await titlesOf(ui)).toEqual(['Title only'])
  await ui.unmount()
})

test('a queue call that fails after its questions were checked leaves the queue as it was, and a retry with the same ids succeeds', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('kept')] })
  await clock.settle()
  seen.refuse.open = 'no seat for the pane'

  const failed = await queue($, { questions: [question('new')] }, 'toolu_q2')
  await clock.settle()

  expect(failed.deny).toContain('the queue failed')
  const ui = await drawn($)
  expect(await titlesOf(ui)).toEqual(['Title kept'])

  delete seen.refuse.open
  const retried = await queue($, { questions: [question('new')] }, 'toolu_q3')
  await clock.settle()

  expect(sentText(retried)).toBe('{"queued":["new"]}')
  expect(await titlesOf(ui)).toEqual(['Title kept', 'Title new'])
  await ui.unmount()
})

test('a second queue call adds its questions after the open ones in the same pane', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('early')] })
  await clock.settle()
  const ui = await drawn($)
  expect(await titlesOf(ui)).toEqual(['Title early'])

  await queue($, { questions: [question('late')] }, 'toolu_q2')
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title early', 'Title late'])
  expect(new Set(seen.opens.map(open => open.id))).toEqual(new Set([PENDING_PANE_ID]))
  await ui.unmount()
})

test('an ask round still opens, collects and returns while questions are queued', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [question('queued')] })
  await clock.settle()

  const answer = ask($, { questions: [question('asked', { recommended: 'b' })] })
  await clock.settle()
  const ui = await $.ui.mount(pane(ASK_PANE_ID))
  await ui.press({ key: 'accept' })
  await ui.press({ key: 'send' })

  expect(sentText(await answer)).toBe('{"cancelled":false,"answers":[{"id":"asked","choice":"b"}]}')
  expect(seen.opens.map(open => open.id)).toContain(ASK_PANE_ID)
  const pending = await drawn($)
  expect(await titlesOf(pending)).toEqual(['Title queued'])
  await pending.unmount()
  await ui.unmount()
})

test('an input that is not an object is refused naming the root', () => {
  for (const input of [null, undefined, 'questions', 42, [question('q')]]) {
    const parsed = parseQueue(input, [])

    expect(parsed, String(input)).toMatchObject({ isValid: false, field: 'queue' })
  }
})

const FOCUS_HINT = 'Click here or press ctrl+x tab to answer'
const STORED = { plugin: PLUGIN, key: 'queue' } as const

/** One question with options labelled by the question's id, so a row says which question it belongs to. */
const named = (id: string, extra: object = {}) => ({
  id,
  title: `Title ${id}`,
  options: [{ id: 'a', label: `${id}-a` }, { id: 'b', label: `${id}-b` }],
  ...extra,
})

/** A question of three options, `a` to `c`, labelled by the question's id. */
const triple = (id: string) => ({ id, title: `Title ${id}`, options: ['a', 'b', 'c'].map(each => ({ id: each, label: `${id}-${each}` })) })

/** Draws the pending pane as the engine does while the person has, or has not, given it the keyboard. */
const drawnWithKeys = ($: Engine, isFocused: boolean) => $.ui.mount({ ...pane(PENDING_PANE_ID), props: { ...pane(PENDING_PANE_ID).props, isFocused } })

type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] }

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null

/** Every string an element shows, descendants included; a Button shows its label. */
const textOf = (node: unknown): string => {
  if (typeof node === 'string') return node
  if (!isNode(node)) return ''
  const label = node.type === 'Button' && typeof node.props?.['label'] === 'string' ? [node.props['label']] : []

  return [...label, ...(node.children ?? []).map(textOf)].join(' ')
}

const blank = (count: unknown) => Array.from({ length: Number(count ?? 0) }, () => '')

/** The rows a drawn tree takes, one string per row and an empty one for a blank row: a text or a button is one row, a column stacks its children with its gap between them, a row is as tall as its tallest child, a margin adds blank rows. */
function rowsOfTree(node: unknown): string[] {
  if (typeof node === 'string') return [node]
  if (!isNode(node)) return []
  if (node.type !== 'Box') return [textOf(node).replace(/\s+/g, ' ').trim()]
  const props = node.props ?? {}
  const children = (node.children ?? []).map(rowsOfTree).filter(rows => rows.length > 0)
  const inside =
    props['flexDirection'] === 'column'
      ? children.flatMap((rows, at) => [...(at > 0 ? blank(props['gap']) : []), ...rows])
      : Array.from({ length: Math.max(0, ...children.map(rows => rows.length)) }, (_, row) => children.map(rows => rows[row] ?? '').filter(text => text !== '').join(' '))

  return [...blank(props['marginTop']), ...inside, ...blank(props['marginBottom'])]
}

const rowsDrawn = async (ui: Drawn) => rowsOfTree(await ui.drawn())

/** The option rows that carry the spine, as they read. */
const spineRows = async (ui: Drawn) => (await rowsDrawn(ui)).filter(row => row.startsWith('▌'))

/** The hotkey of each option Button, in the order the buttons are drawn. */
const hotkeysOf = async (ui: Drawn) => (await ui.findAll({ type: 'Button' })).filter(button => !isDismiss(button)).map(button => button.props['hotkey'])

/** Presses the button that shows the label. */
async function pressLabelled(ui: Drawn, label: string) {
  const button = (await ui.findAll({ type: 'Button' })).find(each => String(each.props['label']).endsWith(` ${label}`))
  await ui.press({ key: button?.key ?? '' })
}

/**
 * What a reload or an older version left in the store: the queue's cursor as given, or none.
 *
 * Reads show it from `arm()` until the mod first writes, so the queue is built by `queue` calls first.
 */
function storedCursor(on: On, cursor: number | undefined) {
  let isArmed = false
  on('state.get', STORED, async (_, e, next) => {
    const result = await next(e)
    const held = result.value?.value as { shape: string; value: Record<string, unknown> } | undefined
    if (!isArmed || result.value === undefined || held === undefined) return result
    const { cursor: _dropped, ...rest } = held.value

    return { value: { ...result.value, value: { ...held, value: cursor === undefined ? rest : { ...rest, cursor } } } }
  })
  on('state.set', STORED, (_, e, next) => {
    isArmed = false

    return next(e)
  })

  return { arm: () => void (isArmed = true) }
}

/** Queues the questions in a session whose store shows the cursor from then on, and draws the pane with the keyboard. */
async function queuedWithCursor($: Engine, on: On, cursor: number | undefined, queued: object[]) {
  const stored = storedCursor(on, cursor)
  const started = await session(on, $)
  await queue($, { questions: queued })
  await started.clock.settle()
  stored.arm()

  return { ...started, ui: await drawnWithKeys($, true) }
}

test('the pending pane draws a header, bold titles, one spine on the recommended option, the marks, and recommended in italic after that option only', async ($, on) => {
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first', { recommended: 'b' }), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)

  const texts = await ui.findAll({ type: 'Text' })
  const header = texts.find(text => text.text === 'Pending')
  expect(header?.props['bold']).toBe(true)
  expect(header?.props['color']).toBe('suggestion')
  expect(texts.find(text => text.text === '2 open')?.props['color']).toBeUndefined()
  expect(await titlesOf(ui)).toEqual(['Title first', 'Title second'])
  expect(await spineRows(ui)).toEqual(['▌ ● first-b recommended'])
  expect(await labelsOf(ui)).toEqual(['○ first-a', '● first-b', '○ second-a', '○ second-b'])
  const spines = texts.filter(text => text.text === '▌')
  expect(spines).toHaveLength(1)
  expect(spines[0]?.props['color']).toBe('suggestion')
  const recommended = texts.filter(text => text.text === 'recommended')
  expect(recommended).toHaveLength(1)
  expect(recommended[0]?.props['italic']).toBe(true)
  await ui.unmount()
})

test('questions with no recommended option put the spine on the first option', async ($, on) => {
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)

  expect(await spineRows(ui)).toEqual(['▌ ○ first-a'])
  await ui.unmount()
})

test('the focus hint is the first line while the pane lacks the keyboard, in bold inverse, and is gone once it has it', async ($, on) => {
  const { clock } = await session(on, $)
  await queue($, { questions: [named('only')] })
  await clock.settle()

  const lacking = await drawnWithKeys($, false)
  const first = (await lacking.findAll({ type: 'Text' }))[0]
  expect(first?.text).toBe(FOCUS_HINT)
  expect(first?.props['bold']).toBe(true)
  expect(first?.props['inverse']).toBe(true)
  expect((await rowsDrawn(lacking))[0]).toBe(FOCUS_HINT)
  await lacking.unmount()

  const holding = await drawnWithKeys($, true)
  expect((await rowsDrawn(holding)).join('\n')).not.toContain(FOCUS_HINT)
  expect((await holding.findAll({ type: 'Text' }))[0]?.text).toBe('Pending')
  await holding.unmount()
})

test('the header row reads Pending, a dot and the open count, with Pending bold in the accent and the count in the default foreground', async ($, on) => {
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)

  const texts = await ui.findAll({ type: 'Text' })
  expect((await rowsDrawn(ui))[0]).toBe('Pending · 2 open')
  expect(texts.find(text => text.text === 'Pending')?.props).toMatchObject({ bold: true, color: 'suggestion' })
  expect(texts.find(text => text.text === '2 open')?.props['color']).toBeUndefined()
  expect(texts.find(text => text.text === '2 open')?.props['bold']).toBeUndefined()
  await ui.unmount()
})

test('the shortcut line reads the moves, the digits of the question under the cursor, and Enter', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, undefined, [named('two'), triple('three')])

  expect((await rowsDrawn(ui)).at(-1)).toBe('↑↓ move · 1-2 pick · Enter pick · d dismiss')
  await ui.unmount()
})

test('the shortcut line counts the digits of the question the cursor has moved to', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, 2, [named('two'), triple('three')])

  expect((await rowsDrawn(ui)).at(-1)).toBe('↑↓ move · 1-3 pick · Enter pick · d dismiss')
  await ui.unmount()
})

test('the arrows and Enter are the keys the pane takes, and a modifier or any other key is left alone', () => {
  const key = (name: string, modifiers: object = {}) => queueKeyAction({ key: name, ...modifiers } as ClientKeyEvent)

  expect(key('up')).toBe('previous-option')
  expect(key('down')).toBe('next-option')
  expect(key('return')).toBe('accept')
  expect(key('left')).toBeUndefined()
  expect(key('x')).toBeUndefined()
  expect(key('down', { ctrl: true })).toBeUndefined()
  expect(key('return', { shift: true })).toBeUndefined()
  expect([...QUEUE_KEYS].sort()).toEqual(['down', 'return', 'up'])
})

test('the cursor moves option by option, crosses from a question last option to the next question first option and back, and stops at both ends', () => {
  const open = [named('first'), named('second')]
  const at = (cursor: number) => underCursor(open, cursor)

  expect(at(moveCursor(open, 0, 'previous'))).toEqual({ id: 'first', choice: 'a' })
  expect(at(moveCursor(open, 0, 'next'))).toEqual({ id: 'first', choice: 'b' })
  expect(at(moveCursor(open, 1, 'next'))).toEqual({ id: 'second', choice: 'a' })
  expect(at(moveCursor(open, 2, 'previous'))).toEqual({ id: 'first', choice: 'b' })
  expect(at(moveCursor(open, 3, 'next'))).toEqual({ id: 'second', choice: 'b' })
  expect(at(moveCursor(open, 3, 'previous'))).toEqual({ id: 'second', choice: 'a' })
})

test('a cursor that is stored past the last option, below the first or not at all reads inside the options', () => {
  const open = [named('first', { recommended: 'b' }), named('second')]

  expect(underCursor(open, 99)).toEqual({ id: 'second', choice: 'b' })
  expect(underCursor(open, -4)).toEqual({ id: 'first', choice: 'a' })
  expect(underCursor(open, undefined)).toEqual({ id: 'first', choice: 'b' })
  expect(underCursor(open, moveCursor(open, 99, 'previous'))).toEqual({ id: 'second', choice: 'a' })
  expect(underCursor([], 5)).toBeUndefined()
})

test('the cursor after a pick of the question under it rests on the recommended option, else the first, of the question now at that place', () => {
  const open = [named('first'), named('middle'), named('last', { recommended: 'b' })]
  const afterMiddle = cursorAfterPick(open, 2, 'middle')
  expect(underCursor(open.filter(each => each.id !== 'middle'), afterMiddle)).toEqual({ id: 'last', choice: 'b' })

  const plain = [named('first'), named('middle'), named('last')]
  expect(underCursor(plain.filter(each => each.id !== 'middle'), cursorAfterPick(plain, 3, 'middle'))).toEqual({ id: 'last', choice: 'a' })
})

test('the cursor after a pick of the last question rests on the new last question, and on the start of an empty queue', () => {
  const open = [named('first'), named('middle', { recommended: 'b' }), named('last')]

  expect(underCursor(open.slice(0, 2), cursorAfterPick(open, 5, 'last'))).toEqual({ id: 'middle', choice: 'b' })
  expect(cursorAfterPick([named('only')], 1, 'only')).toBe(0)
})

test('the cursor after a pick of another question stays on the option it was on', () => {
  const open = [named('first'), named('middle'), named('last')]

  expect(underCursor(open.slice(1), cursorAfterPick(open, 5, 'first'))).toEqual({ id: 'last', choice: 'b' })
  expect(underCursor(open.slice(0, 2), cursorAfterPick(open, 1, 'last'))).toEqual({ id: 'first', choice: 'b' })
  expect(cursorAfterPick(open, 2, 'unknown')).toBe(2)
})

test('the option the cursor names is the one a click pushes, and its question leaves', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, 3, [named('first'), named('second')])
  const target = underCursor([named('first'), named('second')], 3)

  await pressLabelled(ui, `${target?.id}-${target?.choice}`)
  await clock.settle()

  expect(seen.prompts.map(prompt => prompt.text)).toEqual([pushed(target?.id ?? '', target?.choice ?? '')])
  expect(seen.prompts.map(prompt => prompt.text)).toEqual([pushed('second', 'b')])
  expect(await titlesOf(ui)).toEqual(['Title first'])
  await ui.unmount()
})

test('only the buttons of the question under the cursor carry a digit, so a digit picks that question and never another', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, 4, [named('first'), named('second'), triple('third')])

  expect(await hotkeysOf(ui)).toEqual([undefined, undefined, undefined, undefined, '1', '2', '3'])
  const digitTwo = (await ui.findAll({ type: 'Button' })).find(button => button.props['hotkey'] === '2')
  await ui.press({ key: digitTwo?.key ?? '' })
  await clock.settle()

  expect(seen.prompts.map(prompt => prompt.text)).toEqual([pushed('third', 'b')])
  await ui.unmount()
})

test('the digits follow the cursor: the first question carries them while the cursor is on it', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, undefined, [named('first'), named('second'), triple('third')])

  expect(await hotkeysOf(ui)).toEqual(['1', '2', undefined, undefined, undefined, undefined, undefined])
  await ui.unmount()
})

test('a digit past the options of the question under the cursor has no button to press', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, undefined, [named('first'), triple('third')])

  expect((await hotkeysOf(ui)).filter(hotkey => hotkey !== undefined)).toEqual(['1', '2'])
  await ui.unmount()
})

test('after a click on the middle of three questions under the cursor the cursor is on the recommended option of the question now at that place', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 2, [named('first'), named('middle'), named('last', { recommended: 'b' })])
  await pressLabelled(ui, 'middle-a')
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title first', 'Title last'])
  expect(await spineRows(ui)).toEqual(['▌ ● last-b recommended'])
  await ui.unmount()
})

test('after a click on the middle of three questions under the cursor the cursor is on the first option of the question now at that place when it recommends none', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 3, [named('first'), named('middle'), named('last')])
  await pressLabelled(ui, 'middle-b')
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ last-a'])
  await ui.unmount()
})

test('after the last question under the cursor is picked the cursor is on the new last question', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 5, [named('first'), named('middle', { recommended: 'b' }), named('last')])
  await pressLabelled(ui, 'last-b')
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title first', 'Title middle'])
  expect(await spineRows(ui)).toEqual(['▌ ● middle-b recommended'])
  await ui.unmount()
})

test('a click on an earlier question than the cursor leaves the cursor on the same option of the same question', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 5, [named('first'), named('middle'), named('last')])
  await pressLabelled(ui, 'first-a')
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title middle', 'Title last'])
  expect(await spineRows(ui)).toEqual(['▌ ○ last-b'])
  await ui.unmount()
})

test('a click on a later question than the cursor leaves the cursor where it was', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 1, [named('first'), named('middle'), named('last')])
  await pressLabelled(ui, 'last-a')
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ first-b'])
  await ui.unmount()
})

/** What the mod writes to the store, in order: the value of each `state.set`. */
function writesOf(on: On) {
  const written: unknown[] = []
  on('state.set', STORED, (_, e, next) => {
    written.push((e as { value?: unknown }).value)

    return next(e)
  })

  return written
}

/** Queues one question, answers it from the pane, lets the pane close, and queues the next questions. */
async function answeredThenQueued($: Engine, on: On, next: object[]) {
  const started = await session(on, $)
  await queue($, { questions: [named('old')] })
  await started.clock.settle()
  const first = await drawnWithKeys($, true)
  await pressLabelled(first, 'old-a')
  await started.clock.settle()
  await first.unmount()
  await queue($, { questions: next }, 'toolu_next')
  await started.clock.settle()

  return { ...started, ui: await drawnWithKeys($, true) }
}

test('a question queued after the queue emptied starts the cursor on its recommended option, and the pick under the cursor is it', async ($, on) => {
  const { ui, seen, clock } = await answeredThenQueued($, on, [named('fresh', { recommended: 'b' })])

  expect(await spineRows(ui)).toEqual(['▌ ● fresh-b recommended'])
  await pressLabelled(ui, 'fresh-b')
  await clock.settle()

  expect(seen.prompts.map(prompt => prompt.text)).toEqual([pushed('old', 'a'), pushed('fresh', 'b')])
  await ui.unmount()
})

test('a question queued after the queue emptied starts the cursor on its first option when it recommends none', async ($, on) => {
  const { ui } = await answeredThenQueued($, on, [named('fresh')])

  expect(await spineRows(ui)).toEqual(['▌ ○ fresh-a'])
  await ui.unmount()
})

test('a pick of the last open question leaves the stored queue without a cursor, and a pick that leaves questions open keeps one', async ($, on) => {
  const written = writesOf(on)
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)

  await pressLabelled(ui, 'first-a')
  await clock.settle()
  const afterFirst = written.at(-1) as { value: { cursor?: number } }
  await pressLabelled(ui, 'second-a')
  await clock.settle()
  const afterLast = written.at(-1) as { value: { questions: unknown[] } }

  expect(afterFirst.value).toHaveProperty('cursor')
  expect(afterLast.value.questions).toEqual([])
  expect(afterLast.value).not.toHaveProperty('cursor')
  await ui.unmount()
})

test('the only question given back by a refused push comes back with the cursor on its recommended option', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [named('only', { recommended: 'b' })])
  seen.refuse.submit = { drop: 'busy' }

  await pressLabelled(ui, 'only-a')
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ● only-b recommended'])
  await ui.unmount()
})

test('the only question given back by a refused push comes back with the cursor on its first option when it recommends none', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [named('only')])
  seen.refuse.submit = { drop: 'busy' }

  await pressLabelled(ui, 'only-b')
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ only-a'])
  await ui.unmount()
})

test('a refused push after a click on an earlier question than the cursor leaves the cursor on the same option of the same question', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, 3, [named('first'), named('second')])
  seen.refuse.submit = { drop: 'busy' }

  await pressLabelled(ui, 'first-a')
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title first', 'Title second'])
  expect(await spineRows(ui)).toEqual(['▌ ○ second-b'])
  await ui.unmount()
})

test('a refused push after a click on a later question than the cursor leaves the cursor where it was', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, 1, [named('first'), named('second')])
  seen.refuse.submit = { drop: 'busy' }

  await pressLabelled(ui, 'second-a')
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ first-b'])
  await ui.unmount()
})

test('a refused push after a click on the cursor question puts the cursor back on the option it was on', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, 3, [named('first'), named('second', { recommended: 'a' }), named('third')])
  seen.refuse.submit = { drop: 'busy' }

  await pressLabelled(ui, 'second-a')
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ second-b'])
  await ui.unmount()
})

test('a refused push after the pick under the cursor puts the cursor back on that option', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, 5, [named('first'), named('second'), named('third')])
  const target = underCursor([named('first'), named('second'), named('third')], 5)
  seen.refuse.submit = { drop: 'busy' }

  await pressLabelled(ui, `${target?.id}-${target?.choice}`)
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ third-b'])
  await ui.unmount()
})

test('a stored cursor past the last option is drawn on the last option without throwing', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, 99, [named('first'), named('second')])

  expect(await spineRows(ui)).toEqual(['▌ ○ second-b'])
  await ui.unmount()
})

test('a queue stored without a cursor draws the cursor on the first question recommended option', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, undefined, [named('first', { recommended: 'b' }), named('second')])

  expect(await spineRows(ui)).toEqual(['▌ ● first-b recommended'])
  await ui.unmount()
})

/** The rows the open asked for, and the rows of the tree the pane drew, for questions queued while the pane lacks the keyboard. */
async function askedAndDrawn($: Engine, on: On, queued: object[]) {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: queued })
  await clock.settle()
  const ui = await drawnWithKeys($, false)
  const drawnRows = (await rowsDrawn(ui)).length
  await ui.unmount()

  return { asked: seen.opens.at(-1)?.rows ?? 0, drawnRows }
}

const withOptions = (id: string, count: number, extra: object = {}) =>
  question(id, { options: Array.from({ length: count }, (_, index) => ({ id: `o${index}`, label: `Option ${index}` })), ...extra })

test('the rows the open asks for are the rows drawn, for one question of two options', async ($, on) => {
  const { asked, drawnRows } = await askedAndDrawn($, on, [withOptions('only', 2)])

  // hint, header, blank, title, blank, two options with a blank between, blank, the Dismiss row, blank, shortcut line
  expect(drawnRows).toBe(1 + 1 + 1 + 1 + 1 + 3 + 1 + 1 + 1 + 1)
  expect(asked).toBe(drawnRows)
})

test('the rows the open asks for are the rows drawn, for three questions of six options', async ($, on) => {
  const { asked, drawnRows } = await askedAndDrawn($, on, [withOptions('a', 6), withOptions('b', 6), withOptions('c', 6)])

  // hint, header, blank, three questions of title, blank, eleven option rows, blank and the Dismiss row with two blank rows between them, blank, shortcut line
  expect(drawnRows).toBe(1 + 1 + 1 + 3 * (1 + 1 + 11 + 1 + 1) + 2 * 2 + 1 + 1)
  expect(asked).toBe(drawnRows)
})

test('a title that wraps at the pane columns asks for the rows it wraps to', async ($, on) => {
  const { asked, drawnRows } = await askedAndDrawn($, on, [withOptions('only', 2, { title: 'w'.repeat(170) })])

  // 170 characters in 80 columns take 3 rows, where the drawn tree holds the title as one
  expect(asked).toBe(drawnRows + 2)
})

test('dismissing an open question takes it out, keeps the others in order, and reports its text and the place it held', () => {
  const open = [named('first'), named('second'), named('third')]
  const dismissed = dismiss(open, 'second')

  expect(dismissed?.open).toEqual([named('first'), named('third')])
  expect(dismissed?.text).toBe('{"pending_answer":{"id":"second","dismissed":true}}')
  expect(dismissed?.question).toEqual(named('second'))
  expect(dismissed?.index).toBe(1)
})

test('the dismissal text is one JSON line naming the question and the dismissal, ids verbatim', () => {
  expect(dismissalText('bucket')).toBe('{"pending_answer":{"id":"bucket","dismissed":true}}')
  expect(dismissalText('a b')).toBe('{"pending_answer":{"id":"a b","dismissed":true}}')
})

test('dismissing an id that is not open does nothing', () => {
  expect(dismiss([named('first')], 'unknown')).toBeUndefined()
  expect(dismiss([], 'first')).toBeUndefined()
})

test('a dismissed question restored after a refusal is back at its place', () => {
  const open = [named('first'), named('second'), named('third')]
  const dismissed = dismiss(open, 'second')

  expect(restoreQuestion(dismissed?.open ?? [], dismissed?.question ?? named('missing'), dismissed?.index ?? 0)).toEqual(open)
})

/** The Dismiss buttons of the pane, in the order of their questions. */
const dismissButtons = async (ui: Drawn) => (await ui.findAll({ type: 'Button' })).filter(isDismiss)

/** Presses the Dismiss button of the question at `index`. */
async function pressDismiss(ui: Drawn, index: number) {
  await ui.press({ key: (await dismissButtons(ui))[index]?.key ?? '' })
}

test('each question ends with one Dismiss button after its last option, in the secondary variant', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, undefined, [named('first'), named('second')])

  expect((await ui.findAll({ type: 'Button' })).map(button => button.props['label'])).toEqual(['○ first-a', '○ first-b', DISMISS, '○ second-a', '○ second-b', DISMISS])
  expect((await dismissButtons(ui)).map(button => button.props['variant'])).toEqual(['secondary', 'secondary'])
  await ui.unmount()
})

test('a blank row and the Dismiss row follow the last option, lined up under the option labels', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, undefined, [named('first')])

  expect((await rowsDrawn(ui)).slice(4, 9)).toEqual(['▌ ○ first-a', '', '○ first-b', '', DISMISS])
  const dismissRow = (await ui.findAll({ type: 'Box' })).find(box => (box.children ?? []).some(child => typeof child === 'object' && child !== null && (child as Node).props?.['label'] === DISMISS))
  expect(dismissRow?.props['gap']).toBe(1)
  const spacer = (dismissRow?.children ?? [])[0] as Node | undefined
  expect(spacer?.type).toBe('Text')
  expect(textOf(spacer)).toBe(NO_SPINE)
  await ui.unmount()
})

test('with the cursor on the first question only its Dismiss button carries the key d', async ($, on) => {
  const first = await queuedWithCursor($, on, undefined, [named('first'), named('second')])
  expect((await dismissButtons(first.ui)).map(button => button.props['hotkey'])).toEqual(['d', undefined])
  await first.ui.unmount()
})

test('the key d is on the second question Dismiss once the cursor is on that question', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, 2, [named('first'), named('second')])

  expect((await dismissButtons(ui)).map(button => button.props['hotkey'])).toEqual([undefined, 'd'])
  await ui.unmount()
})

test('pressing Dismiss pushes one plugin message with the dismissed JSON line and drops that question, the other stays', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [named('first'), named('second')])

  await pressDismiss(ui, 0)
  await clock.settle()

  expect(seen.prompts).toHaveLength(1)
  expect(seen.prompts[0]).toMatchObject({ text: '{"pending_answer":{"id":"first","dismissed":true}}', wait: false })
  expect(seen.prompts[0]?.origin).toMatchObject({ kind: 'plugin', name: PLUGIN })
  expect(seen.prompts[0]?.origin).not.toHaveProperty('asUser')
  expect(await titlesOf(ui)).toEqual(['Title second'])
  expect(await dismissButtons(ui)).toHaveLength(1)
  expect(seen.closes).toHaveLength(0)
  expect(seen.toasts).toEqual([])
  await ui.unmount()
})

test('the Dismiss button carrying d is pressed by that key and pushes the dismissal of the question under the cursor', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, 2, [named('first'), named('second')])
  const keyed = (await ui.findAll({ type: 'Button' })).find(button => button.props['hotkey'] === 'd')

  await ui.press({ key: keyed?.key ?? '' })
  await clock.settle()

  expect(seen.prompts.map(prompt => prompt.text)).toEqual(['{"pending_answer":{"id":"second","dismissed":true}}'])
  await ui.unmount()
})

test('dismissing the last open question closes the pane', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [named('first'), named('second')])

  await pressDismiss(ui, 0)
  await clock.settle()
  expect(seen.closes).toHaveLength(0)
  await pressDismiss(ui, 0)
  await clock.settle()

  expect(seen.prompts.map(prompt => prompt.text)).toEqual(['{"pending_answer":{"id":"first","dismissed":true}}', '{"pending_answer":{"id":"second","dismissed":true}}'])
  expect(seen.closes).toEqual([expect.objectContaining({ id: PENDING_PANE_ID })])
  await ui.unmount()
})

test('a refused push of a dismissal puts the question back at its place, names it in a toast, and keeps the cursor from before', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, 3, [named('first'), named('second', { recommended: 'a' }), named('third')])
  seen.refuse.submit = { drop: 'busy' }

  await pressDismiss(ui, 1)
  await clock.settle()

  expect(seen.toasts).toHaveLength(1)
  expect(seen.toasts[0]).toContain('second')
  expect(seen.toasts[0]).toContain('busy')
  expect(await titlesOf(ui)).toEqual(['Title first', 'Title second', 'Title third'])
  expect(await spineRows(ui)).toEqual(['▌ ○ second-b'])
  await ui.unmount()
})

test('a refused push of a dismissal of a question the cursor is not on leaves the cursor on its option', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, 3, [named('first'), named('second')])
  seen.refuse.submit = { reject: 'engine down' }

  await pressDismiss(ui, 0)
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title first', 'Title second'])
  expect(await spineRows(ui)).toEqual(['▌ ○ second-b'])
  await ui.unmount()
})

test('a refused dismissal of the only question reopens the pane that the dismissal had closed', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [named('only')])
  seen.refuse.submit = { drop: 'blocked' }

  await pressDismiss(ui, 0)
  await clock.settle()

  expect(seen.closes).toEqual([expect.objectContaining({ id: PENDING_PANE_ID })])
  expect(seen.opens).toHaveLength(2)
  expect(await titlesOf(ui)).toEqual(['Title only'])
  await ui.unmount()
})

test('after dismissing the question under the cursor the cursor is on the recommended option of the question now at that place', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 2, [named('first'), named('middle'), named('last', { recommended: 'b' })])

  await pressDismiss(ui, 1)
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title first', 'Title last'])
  expect(await spineRows(ui)).toEqual(['▌ ● last-b recommended'])
  await ui.unmount()
})

test('after dismissing the question under the cursor the cursor is on the first option of the question now at that place when it recommends none', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 3, [named('first'), named('middle'), named('last')])

  await pressDismiss(ui, 1)
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ last-a'])
  await ui.unmount()
})

for (const [cursor, row] of [[0, '▌ ○ first-a'], [1, '▌ ○ first-b'], [2, '▌ ○ second-a'], [3, '▌ ○ second-b']] as const) {
  test(`with the cursor at ${cursor} the spine is on the option ${row} and on no Dismiss row`, async ($, on) => {
    const { ui } = await queuedWithCursor($, on, cursor, [named('first'), named('second')])

    expect(await spineRows(ui)).toEqual([row])
    await ui.unmount()
  })
}

test('the arrows cross from the last option of a question to the first of the next without a stop on a Dismiss row', () => {
  const open = [named('first'), named('second')]

  expect(underCursor(open, moveCursor(open, 1, 'next'))).toEqual({ id: 'second', choice: 'a' })
  expect(underCursor(open, moveCursor(open, 2, 'previous'))).toEqual({ id: 'first', choice: 'b' })
})

test('the queue tool tells the model that the owner may dismiss a question and the JSON line that arrives then', async ($, on) => {
  const { seen } = await session(on, $)
  const description = seen.tools.find(tool => tool.name === 'queue')?.description

  expect(description).toContain('{"pending_answer":{"id":"<question id>","dismissed":true}}')
})

const PENDING = 'mcp__question-round__pending'

/** Calls `pending` as the model does; the input may be malformed on purpose. */
const pending = ($: Engine, input: object = {}, id = 'toolu_p') => $.tool.run({ tool: PENDING, tool_use_id: id, questions: [], ...input })

const given = (id: string, choice: string) => ({ id, choice })
const dismissed = (id: string) => ({ id, dismissed: true as const })

test('a pending call with no withdraw, or an empty one, or ids that are open, is valid and names what to withdraw', () => {
  const open = [named('a'), named('b')]

  expect(parsePending({}, open)).toEqual({ isValid: true, withdraw: [] })
  expect(parsePending({ withdraw: [] }, open)).toEqual({ isValid: true, withdraw: [] })
  expect(parsePending({ withdraw: ['b'] }, open)).toEqual({ isValid: true, withdraw: ['b'] })
})

test('a withdraw id that is not open is refused naming its place and the id', () => {
  const parsed = parsePending({ withdraw: ['a', 'gone'] }, [named('a'), named('b')])

  expect(parsed).toMatchObject({ isValid: false, field: 'withdraw[1]' })
  expect(parsed.isValid ? '' : parsed.message).toContain('gone')
})

test('a withdraw whose first id is not open is refused naming withdraw[0] and the id, though a later one is open', () => {
  const parsed = parsePending({ withdraw: ['gone', 'a'] }, [named('a'), named('b')])

  expect(parsed).toMatchObject({ isValid: false, field: 'withdraw[0]' })
  expect(parsed.isValid ? '' : parsed.message).toContain('gone')
})

test('unrecording an answer takes out the entry that matches the whole answer and keeps a later one for the same question', () => {
  const earlier = given('a', 'x')
  const later = given('a', 'y')

  expect(unrecordAnswer([earlier, later], earlier)).toEqual([later])
  expect(unrecordAnswer([given('a', 'x'), dismissed('a')], dismissed('a'))).toEqual([given('a', 'x')])
})

test('a withdraw that is not a list, or holds an id that is not a string, is refused naming the field', () => {
  const open = [named('a')]

  expect(parsePending({ withdraw: 'a' }, open)).toMatchObject({ isValid: false, field: 'withdraw' })
  expect(parsePending({ withdraw: ['a', 3] }, open)).toMatchObject({ isValid: false, field: 'withdraw[1]' })
})

test('the 101st recorded answer drops the oldest, and the 100 kept stay in the order given', () => {
  const first = Array.from({ length: 100 }, (_, index) => given(`q${index}`, 'a'))
  const recorded = recordAnswer(first, dismissed('last'))

  expect(recorded).toHaveLength(100)
  expect(recorded[0]).toEqual(given('q1', 'a'))
  expect(recorded.at(-1)).toEqual(dismissed('last'))
  expect(recorded.slice(0, 99)).toEqual(first.slice(1))
})

test('the pending text lists the open questions as queued and the answers in the order given', () => {
  const open = [named('q1'), named('q2')]
  const text = pendingText(open, [given('a', 'x'), dismissed('b')])

  expect(text).toBe(`{"open":[${JSON.stringify(open[0])},${JSON.stringify(open[1])}],"answered":[{"id":"a","choice":"x"},{"id":"b","dismissed":true}]}`)
})

test('pending is registered at session start, always offered, with an input schema', async ($, on) => {
  const { seen } = await session(on, $)
  const tool = seen.tools.find(each => each.name === 'pending')

  expect(tool?.isDeferred).toBe(false)
  expect(tool?.inputSchema).toMatchObject({ type: 'object' })
})

test('pending on an empty queue returns no open question and no answer, and closes no pane', async ($, on) => {
  const { seen } = await session(on, $)

  expect(sentText(await pending($))).toBe('{"open":[],"answered":[]}')
  expect(seen.closes).toHaveLength(0)
})

test('pending returns the open questions as queued, and no answers for a queue stored without the record', async ($, on) => {
  const written = writesOf(on)
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()

  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('first'), named('second')], answered: [] }))
  expect(written.every(value => !JSON.stringify(value).includes('answered'))).toBe(true)
})

test('pending returns a pick and a dismissal that reached the model in the order given, and neither is open', async ($, on) => {
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second'), named('third')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)

  await pressDismiss(ui, 1)
  await clock.settle()
  await pressLabelled(ui, 'first-b')
  await clock.settle()

  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('third')], answered: [dismissed('second'), given('first', 'b')] }))
  await ui.unmount()
})

test('pending leaves out an answer whose push was refused, and the question is open', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)
  await pressLabelled(ui, 'first-a')
  await clock.settle()
  seen.refuse.submit = { drop: 'busy' }

  await pressLabelled(ui, 'second-a')
  await clock.settle()

  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('second')], answered: [given('first', 'a')] }))
  await ui.unmount()
})

test('the answers given stay after a question is queued, and a later pick is recorded after them', async ($, on) => {
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)
  await pressLabelled(ui, 'first-a')
  await clock.settle()

  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('second')], answered: [given('first', 'a')] }))
  await queue($, { questions: [named('third')] }, 'toolu_q2')
  await clock.settle()
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('second'), named('third')], answered: [given('first', 'a')] }))
  await pressLabelled(ui, 'third-a')
  await clock.settle()

  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('second')], answered: [given('first', 'a'), given('third', 'a')] }))
  await ui.unmount()
})

test('the answers given stay when a queue call fails after its questions were stored', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)
  await pressLabelled(ui, 'first-a')
  await clock.settle()
  seen.refuse.open = 'no seat for the pane'

  const failed = await queue($, { questions: [named('third')] }, 'toolu_q2')
  await clock.settle()

  expect(failed.deny).toContain('the queue failed')
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('second')], answered: [given('first', 'a')] }))
  await ui.unmount()
})

test('withdrawing one of two open questions takes it out of the pane without a push or an answer, and the result holds the other', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)

  const result = await pending($, { withdraw: ['first'] })
  await clock.settle()

  expect(sentText(result)).toBe(JSON.stringify({ open: [named('second')], answered: [] }))
  expect(await titlesOf(ui)).toEqual(['Title second'])
  expect(seen.prompts).toHaveLength(0)
  expect(seen.closes).toHaveLength(0)
  await ui.unmount()
})

test('withdrawing with an empty list changes nothing and returns the text', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first')] })
  await clock.settle()

  expect(sentText(await pending($, { withdraw: [] }))).toBe(JSON.stringify({ open: [named('first')], answered: [] }))
  expect(seen.closes).toHaveLength(0)
})

test('withdrawing the question under the cursor puts the cursor on the recommended option of the question now at that place', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 2, [named('first'), named('middle'), named('last', { recommended: 'b' })])

  await pending($, { withdraw: ['middle'] })
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ● last-b recommended'])
  await ui.unmount()
})

test('withdrawing the question under the cursor puts the cursor on the first option of the question now at that place when it recommends none', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 2, [named('first'), named('middle'), named('last')])

  await pending($, { withdraw: ['middle'] })
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ last-a'])
  await ui.unmount()
})

test('withdrawing a question before the cursor leaves the cursor on the option it was on', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 3, [named('first'), named('second')])

  await pending($, { withdraw: ['first'] })
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ second-b'])
  await ui.unmount()
})

test('withdrawing every open question closes the pane and returns the empty text', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()

  const result = await pending($, { withdraw: ['second', 'first'] })
  await clock.settle()

  expect(sentText(result)).toBe('{"open":[],"answered":[]}')
  expect(seen.closes).toEqual([expect.objectContaining({ id: PENDING_PANE_ID })])
  expect(seen.prompts).toHaveLength(0)
})

test('withdrawing with the first id not open and a later one open is refused naming withdraw[0], and the open one stays', async ($, on) => {
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()

  const refused = await pending($, { withdraw: ['gone', 'first'] })

  expect(refused.deny).toContain('withdraw[0]')
  expect(refused.deny).toContain('gone')
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('first'), named('second')], answered: [] }))
})

test('a pane that cannot close after a withdrawal emptied the queue still returns the text, and tells the owner', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first')] })
  await clock.settle()
  seen.refuse.close = 'no pane to close'

  const result = await pending($, { withdraw: ['first'] })
  await clock.settle()

  expect(result.deny).toBeUndefined()
  expect(sentText(result)).toBe('{"open":[],"answered":[]}')
  expect(seen.toasts).toHaveLength(1)
  // The reason is the engine's own text for the rejected close.
  expect(seen.toasts[0]).toContain('ui.close')
  expect(sentText(await pending($))).toBe('{"open":[],"answered":[]}')
})

test('withdrawing an id that is not open is refused naming it, and every question stays open', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)

  const refused = await pending($, { withdraw: ['first', 'gone'] })
  await clock.settle()

  expect(refused.deny).toContain('withdraw[1]')
  expect(refused.deny).toContain('gone')
  expect(await titlesOf(ui)).toEqual(['Title first', 'Title second'])
  expect(seen.closes).toHaveLength(0)
  await ui.unmount()
})

test('a withdraw that is not a list is refused naming the field', async ($, on) => {
  await session(on, $)

  const refused = await pending($, { withdraw: 'first' })

  expect(refused.deny).toContain('withdraw')
})

test('the pending tool tells the model its result, withdraw, and that it can reread after a compaction', async ($, on) => {
  const { seen } = await session(on, $)
  const description = seen.tools.find(tool => tool.name === 'pending')?.description ?? ''

  expect(description).toContain('open')
  expect(description).toContain('answered')
  expect(description).toContain('withdraw')
  expect(description).toContain('compaction')
})

test('the queue tool tells the model it can call pending to reread', async ($, on) => {
  const { seen } = await session(on, $)
  const description = seen.tools.find(tool => tool.name === 'queue')?.description

  expect(description).toContain('call `pending`')
})

/** The options each write of the queue through the mod carries, in order: `lasts` is what keeps the value with the conversation. */
function keptByWrites(on: On) {
  const lasts: unknown[] = []
  on('state.set', STORED, (_, e, next) => {
    if (next.origin.plugin === PLUGIN) lasts.push((e as { lasts?: unknown }).lasts)

    return next(e)
  })

  return lasts
}

/** Expects the writes made since `from` to be at least `count` and every one to keep the queue with the transcript. */
const expectKeptSince = (lasts: readonly unknown[], from: number, count = 1) => {
  const made = lasts.slice(from)
  expect(made.length).toBeGreaterThanOrEqual(count)
  expect(made.every(each => each === 'transcript')).toBe(true)
}

test('a queue call keeps the queue with the transcript', async ($, on) => {
  const lasts = keptByWrites(on)
  const { clock } = await session(on, $)

  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()

  expectKeptSince(lasts, 0)
})

test('a pick keeps the queue with the transcript', async ($, on) => {
  const lasts = keptByWrites(on)
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)
  const before = lasts.length

  await pressLabelled(ui, 'first-a')
  await clock.settle()

  expectKeptSince(lasts, before)
  await ui.unmount()
})

test('a dismissal keeps the queue with the transcript', async ($, on) => {
  const lasts = keptByWrites(on)
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)
  const before = lasts.length

  await pressDismiss(ui, 0)
  await clock.settle()

  expectKeptSince(lasts, before)
  await ui.unmount()
})

test('the question given back after a refused push keeps the queue with the transcript', async ($, on) => {
  const lasts = keptByWrites(on)
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const ui = await drawnWithKeys($, true)
  seen.refuse.submit = { drop: 'blocked' }
  const before = lasts.length

  await pressLabelled(ui, 'first-a')
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title first', 'Title second'])
  // The pick's write and the give-back's write are two.
  expectKeptSince(lasts, before, 2)
  await ui.unmount()
})

test('a withdrawal through pending keeps the queue with the transcript', async ($, on) => {
  const lasts = keptByWrites(on)
  const { clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const before = lasts.length

  await pending($, { withdraw: ['first'] })
  await clock.settle()

  expectKeptSince(lasts, before)
})

test('the rollback of a queue call whose pane failed to open keeps the queue with the transcript', async ($, on) => {
  const lasts = keptByWrites(on)
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('kept')] })
  await clock.settle()
  seen.refuse.open = 'no seat for the pane'
  const before = lasts.length

  const failed = await queue($, { questions: [named('new')] }, 'toolu_q2')
  await clock.settle()

  expect(failed.deny).toContain('the queue failed')
  // The call's write and the rollback's write are two.
  expectKeptSince(lasts, before, 2)
})

/**
 * What a resume leaves in the store: reads show the queue as given until the mod first writes it.
 *
 * @param {On} on - The test's registrar.
 * @returns {{ bring: (value: object) => void }} `bring` sets the queue the store shows from then on.
 */
function keptStore(on: On) {
  let kept: object | undefined
  on('state.get', STORED, async (_, e, next) => {
    const result = await next(e)
    if (kept === undefined) return result

    return { value: { value: { shape: 'queue-1', value: kept }, version: result.value?.version ?? 0 } }
  })
  on('state.set', STORED, (_, e, next) => {
    kept = undefined

    return next(e)
  })

  return { bring: (value: object) => void (kept = value) }
}

/** Starts a session whose store shows the kept queue from the first read, as when a process starts on a resumed conversation. */
async function startedOn($: Engine, on: On, value: object, surfaces?: readonly RenderSurface[]) {
  const seen = standIn(on, surfaces)
  const clock = mock.clock(on)
  keptStore(on).bring(value)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  return { seen, clock }
}

const KEPT_OPEN = { questions: [named('first'), named('second')], cursor: 3, answered: [given('old', 'a')] }

// What two questions of two options each ask for: the focus line, the header, two blank rows, 7 rows a question, one blank row between them and the shortcut line.
const TWO_QUESTIONS_ROWS = 21

test('a kept queue with open questions present at the start opens the pending pane once, unfocused and without waiting', async ($, on) => {
  const { seen } = await startedOn($, on, KEPT_OPEN)

  expect(seen.opens).toHaveLength(1)
  expect(seen.opens[0]).toMatchObject({ id: PENDING_PANE_ID, rows: TWO_QUESTIONS_ROWS })
  expect(seen.opens[0]?.focus).toBeUndefined()
  expect(seen.opens[0]?.wait).toBeUndefined()
})

test('a kept queue with no open question present at the start opens no pane and closes none', async ($, on) => {
  const { seen } = await startedOn($, on, { questions: [], answered: [given('old', 'a')] })

  expect(seen.opens).toHaveLength(0)
  expect(seen.closes).toHaveLength(0)
})

test('a kept queue with open questions opens no pane at a start on a surface without the terminal', async ($, on) => {
  const { seen } = await startedOn($, on, KEPT_OPEN, ['desktop'])

  expect(seen.opens).toHaveLength(0)
})

test('the pane reopened from a kept queue draws the kept questions on the kept cursor', async ($, on) => {
  const { clock } = await startedOn($, on, KEPT_OPEN)
  const ui = await drawnWithKeys($, true)
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title first', 'Title second'])
  expect(await spineRows(ui)).toEqual(['▌ ○ second-b'])
  await ui.unmount()
})

test('pending returns the open questions and the answers a kept queue brought back', async ($, on) => {
  await startedOn($, on, KEPT_OPEN)

  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('first'), named('second')], answered: [given('old', 'a')] }))
})

test('a session that starts with no open question closes the pending pane that is still placed', async ($, on) => {
  const store = keptStore(on)
  const { seen } = await session(on, $)
  await queue($, { questions: [named('first')] })
  store.bring({ questions: [] })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(seen.closes.map(each => each.id)).toEqual([PENDING_PANE_ID])
  expect(lineOf(seen)).toBeUndefined()
})

test('a session that starts with no open question and no pending pane closes nothing', async ($, on) => {
  const { seen } = await session(on, $)

  expect(seen.closes).toHaveLength(0)
})

test('a session that starts with open questions and the pending pane already placed leaves it as it is', async ($, on) => {
  const { seen } = await session(on, $)
  await queue($, { questions: [named('first')] })
  const opened = seen.opens.length

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(seen.opens).toHaveLength(opened)
  expect(seen.closes).toHaveLength(0)
})

/** What a session that ends for `reason` carries; the engine answers beneath the mod. */
const ending = (reason: 'clear' | 'resume') => ({ reason, sessionId: 'ended', resume: { id: 'ended' } }) as const

/** Answers `session.end` beneath the mod, as the engine does. */
const answerEnd = (on: On) => on('session.end', (_, e) => ({ sessionId: e.sessionId }))

test('a /clear closes the pending pane, which the new conversation has nothing to list in', async ($, on) => {
  answerEnd(on)
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first')] })
  await clock.settle()

  await $.session.end(ending('clear'))

  expect(seen.closes.map(each => each.id)).toEqual([PENDING_PANE_ID])
})

test('a resume leaves the pending pane open, since the kept queue comes back after the end', async ($, on) => {
  answerEnd(on)
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first')] })
  await clock.settle()

  await $.session.end(ending('resume'))

  expect(seen.closes).toHaveLength(0)
})

test('a /clear with no pending pane closes nothing and tells nobody', async ($, on) => {
  answerEnd(on)
  const { seen } = await session(on, $)

  await $.session.end(ending('clear'))

  expect(seen.closes).toHaveLength(0)
  expect(seen.toasts).toEqual([])
})

test('a pane that cannot close at a /clear tells the owner and does not fail the end', async ($, on) => {
  answerEnd(on)
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first')] })
  await clock.settle()
  seen.refuse.close = 'no pane to close'

  const ended = await $.session.end(ending('clear'))

  expect(ended).toEqual({ sessionId: 'ended' })
  expect(seen.toasts).toHaveLength(1)
  expect(seen.toasts[0]).toContain('ui.close')
})

const VALID_STORED = named('valid')
const NO_OPTIONS_STORED = { id: 'broken', title: 'Title broken', options: [] }

test('a kept queue reads as given when every part of it holds', () => {
  const stored = { questions: [named('first'), named('second', { recommended: 'b' })], cursor: 3, answered: [given('old', 'a'), dismissed('older')] }

  expect(keptQueue(stored)).toEqual(stored)
})

test('a kept value that is not an object, or holds no list of questions, reads as the empty queue', () => {
  for (const value of [undefined, null, 'queue', 7, [], { questions: 'first' }, { questions: { id: 'first' } }, {}]) {
    expect(keptQueue(value)).toEqual({ questions: [] })
  }
})

test('a kept question that breaks the rules of a question is dropped and the valid ones stay in order', () => {
  const brokenRecommended = { ...named('recommends-nothing'), recommended: 'zzz' }
  const duplicatedOption = { id: 'twins', title: 'Title twins', options: [{ id: 'a', label: 'one' }, { id: 'a', label: 'two' }] }
  const notAQuestion = 'first'
  const noTitle = { id: 'untitled', options: named('x').options }

  const read = keptQueue({ questions: [NO_OPTIONS_STORED, named('first'), brokenRecommended, duplicatedOption, notAQuestion, noTitle, null, named('second')] })

  expect(read.questions).toEqual([named('first'), named('second')])
})

test('a kept id that repeats keeps the first question of that id', () => {
  const read = keptQueue({ questions: [named('same', { recommended: 'a' }), named('other'), named('same', { recommended: 'b' })] })

  expect(read.questions).toEqual([named('same', { recommended: 'a' }), named('other')])
})

test('a kept queue of more than the most open questions keeps the first ones', () => {
  const many = Array.from({ length: MOST_OPEN + 5 }, (_, index) => named(`q${index}`))

  const read = keptQueue({ questions: many })

  expect(read.questions).toEqual(many.slice(0, MOST_OPEN))
})

test('a kept answer of neither shape is dropped and the others stay in order', () => {
  const read = keptQueue({
    questions: [],
    answered: [given('a', 'x'), { id: 'b' }, { id: 'c', choice: 3 }, { id: 'd', dismissed: false }, 'e', null, { choice: 'x' }, dismissed('f'), { id: '', choice: 'x' }],
  })

  expect(read.answered).toEqual([given('a', 'x'), dismissed('f')])
})

test('a kept record of more than the most answers keeps the most recent ones', () => {
  const answers = Array.from({ length: 105 }, (_, index) => given(`id${index}`, 'a'))

  const read = keptQueue({ questions: [], answered: answers })

  expect(read.answered).toEqual(answers.slice(-100))
})

test('a kept record that is not a list is left out', () => {
  expect(keptQueue({ questions: [], answered: 'all' })).toEqual({ questions: [] })
})

test('a kept cursor that is not a non-negative integer is dropped, and one that is stays', () => {
  for (const cursor of [-1, 1.5, '2', null, true, Number.POSITIVE_INFINITY]) {
    expect(keptQueue({ questions: [named('first')], cursor })).toEqual({ questions: [named('first')] })
  }
  expect(keptQueue({ questions: [named('first')], cursor: 0 })).toEqual({ questions: [named('first')], cursor: 0 })
  expect(keptQueue({ questions: [named('first')], cursor: 3 })).toEqual({ questions: [named('first')], cursor: 3 })
})

test('a kept queue holding a question without options and a valid one draws only the valid one', async ($, on) => {
  const { clock } = await startedOn($, on, { questions: [NO_OPTIONS_STORED, VALID_STORED] })
  const ui = await drawnWithKeys($, true)
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title valid'])
  expect(await labelsOf(ui)).toEqual(['○ valid-a', '○ valid-b'])
  await ui.unmount()
})

test('a queue call succeeds on a kept queue holding a question without options, and the broken one does not come back', async ($, on) => {
  const store = keptStore(on)
  const { clock } = await session(on, $)
  store.bring({ questions: [NO_OPTIONS_STORED, VALID_STORED] })

  const result = await queue($, { questions: [named('new')] }, 'toolu_after')
  await clock.settle()

  expect(sentText(result)).toBe('{"queued":["new"]}')
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [VALID_STORED, named('new')], answered: [] }))
})

test('pending returns only the valid question of a kept queue that also holds one without options', async ($, on) => {
  await startedOn($, on, { questions: [NO_OPTIONS_STORED, VALID_STORED] })

  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [VALID_STORED], answered: [] }))
})

test('a kept queue whose only question has no options opens no pane', async ($, on) => {
  const { seen } = await startedOn($, on, { questions: [NO_OPTIONS_STORED] })

  expect(seen.opens).toHaveLength(0)
})

/** One question without options, which the owner answers by typing. */
const typed = (id: string, extra: object = {}) => ({ id, title: `Title ${id}`, ...extra })

const typedPushed = (id: string, text: string) => JSON.stringify({ pending_answer: { id, text } })

/** The text fields of the pane, in the order of their questions. */
const inputsOf = (ui: Drawn) => ui.findAll({ type: 'Input' })

/** Types `text` into the field of the question at `index` and submits it with Enter. */
async function submitTyped(ui: Drawn, index: number, text: string) {
  const field = (await inputsOf(ui))[index]
  await ui.input({ key: field?.key ?? '', text })
}

/** The elements a drawn tree holds that are not a Box, in drawing order. */
function leavesOf(node: unknown): Node[] {
  if (!isNode(node)) return []
  if (node.type !== 'Box') return [node]

  return (node.children ?? []).flatMap(leavesOf)
}

test('a question without options is valid, with its context and without a recommendation', () => {
  const parsed = parseQueue({ questions: [typed('free', { context: 'Say it in a word' })] }, [])

  expect(parsed).toEqual({ isValid: true, questions: [typed('free', { context: 'Say it in a word' })] })
})

test('an empty list of options is refused naming the options of the question, where an absent one is valid', () => {
  expect(parseQueue({ questions: [typed('first'), typed('second', { options: [] })] }, [])).toMatchObject({ isValid: false, field: 'questions[1].options' })
  expect(parseQueue({ questions: [typed('first')] }, [])).toMatchObject({ isValid: true })
})

test('one option is still refused naming the options, and two to six are still accepted', () => {
  expect(parseQueue({ questions: [question('q', { options: [option('a')] })] }, [])).toMatchObject({ isValid: false, field: 'questions[0].options' })
  expect(parseQueue({ questions: [withOptions('two', 2), withOptions('six', 6)] }, [])).toMatchObject({ isValid: true })
  expect(parseQueue({ questions: [withOptions('seven', 7)] }, [])).toMatchObject({ isValid: false, field: 'questions[0].options' })
})

test('a question without options that carries a recommendation is refused naming the recommendation', () => {
  expect(parseQueue({ questions: [named('first'), typed('free', { recommended: 'a' })] }, [])).toMatchObject({ isValid: false, field: 'questions[1].recommended' })
})

test('a question with options keeps its rules: the recommendation names an option, and option ids are unique', () => {
  expect(parseQueue({ questions: [question('q', { recommended: 'z' })] }, [])).toMatchObject({ isValid: false, field: 'questions[0].recommended' })
  expect(parseQueue({ questions: [question('q', { options: [option('a'), option('a')] })] }, [])).toMatchObject({ isValid: false, field: 'questions[0].options[1].id' })
  expect(parseQueue({ questions: [question('q', { recommended: 'b' })] }, [])).toMatchObject({ isValid: true })
})

test('a control character in the context of a question without options is refused naming the context', () => {
  expect(parseQueue({ questions: [typed('free', { context: 'bell\u0007' })] }, [])).toMatchObject({ isValid: false, field: 'questions[0].context' })
})

test('the ask tool still refuses a question without options naming its options, and opens no pane', async ($, on) => {
  const { seen } = await session(on, $)

  const refused = await ask($, { questions: [typed('free')] })

  expect(refused.deny).toContain('questions[0].options')
  expect(seen.opens).toHaveLength(0)
})

test('a queue call with a question without options is accepted and opens the pending pane', async ($, on) => {
  const { seen, clock } = await session(on, $)

  const result = await queue($, { questions: [typed('free')] })
  await clock.settle()

  expect(sentText(result)).toBe('{"queued":["free"]}')
  expect(seen.opens).toHaveLength(1)
})

test('a kept queue keeps a question without options and drops one whose options are an empty list', () => {
  const read = keptQueue({ questions: [typed('free'), NO_OPTIONS_STORED, named('first'), typed('recommends', { recommended: 'a' })] })

  expect(read.questions).toEqual([typed('free'), named('first')])
})

test('pending returns a question without options as queued', async ($, on) => {
  const { clock } = await session(on, $)
  await queue($, { questions: [typed('free'), named('first')] })
  await clock.settle()

  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [typed('free'), named('first')], answered: [] }))
})

test('a typed answer is one JSON line with the text verbatim and takes the question out of the open ones, reporting its place', () => {
  const open = [named('first'), typed('free'), named('third')]
  const answered = answerTyped(open, 'free', '  eu  ')

  expect(answered?.text).toBe('{"pending_answer":{"id":"free","text":"  eu  "}}')
  expect(answered?.open).toEqual([named('first'), named('third')])
  expect(answered?.question).toEqual(typed('free'))
  expect(answered?.index).toBe(1)
  expect(answered?.given).toEqual({ id: 'free', text: '  eu  ' })
})

test('a typed answer that is empty after trimming, for a question that has options or for an id that is not open does nothing', () => {
  const open = [named('first'), typed('free')]

  expect(answerTyped(open, 'free', '')).toBeUndefined()
  expect(answerTyped(open, 'free', ' \t\n ')).toBeUndefined()
  expect(answerTyped(open, 'first', 'a')).toBeUndefined()
  expect(answerTyped(open, 'unknown', 'a')).toBeUndefined()
})

test('picking an option of a question without options does nothing', () => {
  expect(pick([typed('free')], 'free', 'a')).toBeUndefined()
})

test('the record keeps a typed answer, and taking one out removes that entry whole and no other of the question', () => {
  const record = [{ id: 'free', text: 'eu' }, given('free', 'eu'), dismissed('free'), { id: 'free', text: 'us' }]

  expect(recordAnswer([], { id: 'free', text: 'eu' })).toEqual([{ id: 'free', text: 'eu' }])
  expect(unrecordAnswer(record, { id: 'free', text: 'eu' })).toEqual([given('free', 'eu'), dismissed('free'), { id: 'free', text: 'us' }])
  expect(unrecordAnswer(record, { id: 'free', text: 'other' })).toEqual(record)
  expect(unrecordAnswer(record, dismissed('free'))).toEqual([{ id: 'free', text: 'eu' }, given('free', 'eu'), { id: 'free', text: 'us' }])
  expect(unrecordAnswer(record, given('free', 'eu'))).toEqual([{ id: 'free', text: 'eu' }, dismissed('free'), { id: 'free', text: 'us' }])
})

test('a kept record holds a typed answer and drops one without text', () => {
  const read = keptQueue({ questions: [], answered: [{ id: 'free', text: 'eu' }, { id: 'none', text: '' }, { id: 'num', text: 3 }, given('a', 'x')] })

  expect(read.answered).toEqual([{ id: 'free', text: 'eu' }, given('a', 'x')])
})

test('a question without options draws one text field after its title and its Dismiss row after it, with no option button', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, undefined, [typed('free')])

  const fields = await inputsOf(ui)
  expect(fields).toHaveLength(1)
  expect(fields[0]?.props).toMatchObject({ placeholder: 'Type your answer', submitLabel: 'send' })
  expect(await labelsOf(ui)).toEqual([])
  const leaves = leavesOf(await ui.drawn())
  const from = leaves.findIndex(leaf => textOf(leaf) === 'Title free')
  expect(leaves.slice(from, from + 5).map(leaf => leaf.type)).toEqual(['Text', 'Text', 'Input', 'Text', 'Button'])
  expect(textOf(leaves[from + 4])).toBe(DISMISS)
  await ui.unmount()
})

test('each question without options has a text field of its own, keyed by its question', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, undefined, [typed('one'), named('mid'), typed('two')])

  const keys = (await inputsOf(ui)).map(field => field.key)
  expect(keys).toEqual([answerKey('one'), answerKey('two')])
  expect(new Set(keys).size).toBe(2)
  await ui.unmount()
})

test('submitting a typed answer pushes one plugin message with the text as typed, takes the question out and records the answer', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [typed('free'), named('first')])

  await submitTyped(ui, 0, '  eu  ')
  await clock.settle()

  expect(seen.prompts).toHaveLength(1)
  expect(seen.prompts[0]).toMatchObject({ text: typedPushed('free', '  eu  '), wait: false })
  expect(seen.prompts[0]?.text).toBe('{"pending_answer":{"id":"free","text":"  eu  "}}')
  expect(seen.prompts[0]?.origin).toMatchObject({ kind: 'plugin', name: PLUGIN })
  expect(seen.prompts[0]?.origin).not.toHaveProperty('asUser')
  expect(await titlesOf(ui)).toEqual(['Title first'])
  expect(await inputsOf(ui)).toHaveLength(0)
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('first')], answered: [{ id: 'free', text: '  eu  ' }] }))
  expect(seen.toasts).toEqual([])
  await ui.unmount()
})

test('submitting the answer of the only open question closes the pending pane', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [typed('free')])

  await submitTyped(ui, 0, 'eu')
  await clock.settle()

  expect(seen.closes.map(each => each.id)).toEqual([PENDING_PANE_ID])
  await ui.unmount()
})

test('submitting an empty text or one of blanks pushes nothing and leaves the question open', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [typed('free')])

  await submitTyped(ui, 0, '')
  await submitTyped(ui, 0, '   ')
  await clock.settle()

  expect(seen.prompts).toHaveLength(0)
  expect(await titlesOf(ui)).toEqual(['Title free'])
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [typed('free')], answered: [] }))
  await ui.unmount()
})

test('a typed answer whose push is refused gives the question back with a toast and no record entry', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [named('first'), typed('free')])
  seen.refuse.submit = { drop: 'busy' }

  await submitTyped(ui, 0, 'eu')
  await clock.settle()

  expect(seen.toasts).toHaveLength(1)
  expect(seen.toasts[0]).toContain('free')
  expect(seen.toasts[0]).toContain('busy')
  expect(await titlesOf(ui)).toEqual(['Title first', 'Title free'])
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('first'), typed('free')], answered: [] }))
  await ui.unmount()
})

test('a typed answer whose push is rejected gives the question back at its place', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [typed('free'), named('first')])
  seen.refuse.submit = { reject: 'engine down' }

  await submitTyped(ui, 0, 'eu')
  await clock.settle()

  expect(await titlesOf(ui)).toEqual(['Title free', 'Title first'])
  expect(seen.toasts[0]).toContain('prompt.submit')
  await ui.unmount()
})

test('the arrows cross from the last option of the question before a typed one to the first option of the one after it, never resting on the typed one', () => {
  const open = [named('first'), typed('free'), triple('third')]
  const at = (cursor: number) => underCursor(open, cursor)

  expect(at(1)).toEqual({ id: 'first', choice: 'b' })
  expect(at(moveCursor(open, 1, 'next'))).toEqual({ id: 'third', choice: 'a' })
  expect(at(moveCursor(open, 2, 'previous'))).toEqual({ id: 'first', choice: 'b' })
  expect(at(moveCursor(open, 4, 'next'))).toEqual({ id: 'third', choice: 'c' })
  expect(at(moveCursor(open, 0, 'previous'))).toEqual({ id: 'first', choice: 'a' })
})

test('a queue of typed questions alone has no option under the cursor', () => {
  expect(underCursor([typed('one'), typed('two')], undefined)).toBeUndefined()
  expect(underCursor([typed('one'), typed('two')], 3)).toBeUndefined()
  expect(moveCursor([typed('one')], undefined, 'next')).toBe(0)
})

test('a typed question first leaves the cursor on the first option of the question after it', () => {
  expect(underCursor([typed('free'), named('first')], undefined)).toEqual({ id: 'first', choice: 'a' })
})

test('with the cursor across a typed question the spine, the digits and the shortcut line follow the question under the cursor', async ($, on) => {
  const crossed = await queuedWithCursor($, on, 2, [named('first'), typed('free'), triple('third')])

  expect(await spineRows(crossed.ui)).toEqual(['▌ ○ third-a'])
  expect(await hotkeysOf(crossed.ui)).toEqual([undefined, undefined, '1', '2', '3'])
  expect((await rowsDrawn(crossed.ui)).at(-1)).toBe('↑↓ move · 1-3 pick · Enter pick · d dismiss')
  await crossed.ui.unmount()
})

test('with the cursor before a typed question the shortcut line counts the options of the question under it', async ($, on) => {
  const { ui } = await queuedWithCursor($, on, 1, [named('first'), typed('free'), triple('third')])

  expect(await spineRows(ui)).toEqual(['▌ ○ first-b'])
  expect((await rowsDrawn(ui)).at(-1)).toBe('↑↓ move · 1-2 pick · Enter pick · d dismiss')
  await ui.unmount()
})

test('the Dismiss of a question without options carries no key with the cursor on the question before it', async ($, on) => {
  const before = await queuedWithCursor($, on, 0, [named('first'), typed('free'), triple('third')])

  expect((await dismissButtons(before.ui)).map(button => button.props['hotkey'])).toEqual(['d', undefined, undefined])
  await before.ui.unmount()
})

test('the Dismiss of a question without options carries no key with the cursor on the question after it', async ($, on) => {
  const after = await queuedWithCursor($, on, 2, [named('first'), typed('free'), triple('third')])

  expect((await dismissButtons(after.ui)).map(button => button.props['hotkey'])).toEqual([undefined, undefined, 'd'])
  await after.ui.unmount()
})

test('pressing the Dismiss of a question without options pushes its dismissal and takes it out', async ($, on) => {
  const { ui, seen, clock } = await queuedWithCursor($, on, undefined, [named('first'), typed('free')])

  await pressDismiss(ui, 1)
  await clock.settle()

  expect(seen.prompts.map(prompt => prompt.text)).toEqual([dismissalText('free')])
  expect(await titlesOf(ui)).toEqual(['Title first'])
  await ui.unmount()
})

test('answering a typed question before the cursor keeps the cursor on the option it was on', async ($, on) => {
  const { ui, clock } = await queuedWithCursor($, on, 2, [typed('free'), named('first'), named('second')])

  await submitTyped(ui, 0, 'eu')
  await clock.settle()

  expect(await spineRows(ui)).toEqual(['▌ ○ second-a'])
  await ui.unmount()
})

test('the rows the open asks for are the rows drawn, for one question without options', async ($, on) => {
  const { asked, drawnRows } = await askedAndDrawn($, on, [typed('free')])

  // hint, header, blank, title, blank, the text field, blank, the Dismiss row, blank, shortcut line
  expect(drawnRows).toBe(1 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 1)
  expect(asked).toBe(drawnRows)
})

test('the rows the open asks for are the rows drawn, for a question without options and a question of three options', async ($, on) => {
  const { asked, drawnRows } = await askedAndDrawn($, on, [typed('free'), withOptions('three', 3)])

  // hint, header, blank, the typed question of 5 rows, two blank rows, the three-option question of title, blank, five option rows, blank and the Dismiss row, blank, shortcut line
  expect(drawnRows).toBe(1 + 1 + 1 + 5 + 2 + (1 + 1 + 5 + 1 + 1) + 1 + 1)
  expect(asked).toBe(drawnRows)
})

test('the queue description says options are optional, a question without them takes a typed answer, and names the text line that arrives', () => {
  expect(queueTool.description).toContain('`options` is optional')
  expect(queueTool.description).toContain('without options the owner types the answer')
  expect(queueTool.description).toContain('{"pending_answer":{"id":"<question id>","text":"<typed text>"}}')
})

test('the pending description names the typed answer in the answers it lists', () => {
  expect(pendingTool.description).toContain('{"id":"<question id>","text":"<typed text>"}')
})

test('the pane leaves its keys to a field only while the field of a question open now without options has the ring', () => {
  const open = [named('first'), typed('free')]

  expect(fieldHasKeys(undefined, open)).toBe(false)
  expect(fieldHasKeys('pick-0-0', open)).toBe(false)
  expect(fieldHasKeys('dismiss-1', open)).toBe(false)
  expect(fieldHasKeys(answerKey('free'), open)).toBe(true)
  expect(fieldHasKeys(answerKey('gone'), open)).toBe(false)
  expect(fieldHasKeys(answerKey('first'), open)).toBe(false)
  expect(fieldHasKeys(answerKey('free'), [named('first')])).toBe(false)
})

test('an element is a text field of the pane by its key alone, and a button or nothing is not', () => {
  expect(isAnswerKey(answerKey('free'))).toBe(true)
  expect(isAnswerKey(answerKey('with space'))).toBe(true)
  expect(isAnswerKey('pick-0-0')).toBe(false)
  expect(isAnswerKey('dismiss-1')).toBe(false)
  expect(isAnswerKey(undefined)).toBe(false)
})

const ROUND_SENT = '{"cancelled":false,"answers":[{"id":"asked","choice":"b"}]}'

/** The pending panes the engine was asked to open and to close, in the order of the calls. */
const pendingOpens = (seen: Seen) => seen.opens.filter(open => open.id === PENDING_PANE_ID)
const pendingCloses = (seen: Seen) => seen.closes.filter(close => close.id === PENDING_PANE_ID)

/** Queues the questions, then holds an `ask` round open on its pane. */
async function roundHeldOver($: Engine, on: On, queued: object[]) {
  const { seen, clock } = await session(on, $)
  if (queued.length > 0) await queue($, { questions: queued })
  await clock.settle()
  const answer = ask($, { questions: [question('asked', { recommended: 'b' })] })
  await clock.settle()
  const ui = await $.ui.mount(pane(ASK_PANE_ID))

  return { seen, clock, answer, ui }
}

/** Accepts the page of the round and sends it from the summary. */
async function sendRound(ui: Awaited<ReturnType<typeof roundHeldOver>>['ui']) {
  await ui.press({ key: 'accept' })
  await ui.press({ key: 'send' })
}

test('an ask round closes the pending pane that stands before its own pane opens', async ($, on) => {
  const { seen, answer, ui } = await roundHeldOver($, on, [named('first'), named('second')])

  expect(pendingCloses(seen)).toHaveLength(1)
  expect(seen.panes.slice(0, 3)).toEqual([`open ${PENDING_PANE_ID}`, `close ${PENDING_PANE_ID}`, `open ${ASK_PANE_ID}`])
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('first'), named('second')], answered: [] }))
  await sendRound(ui)
  await answer
  await ui.unmount()
})

test('a queue call while an ask round is held stores the question and opens no pending pane', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first')])
  const opened = pendingOpens(seen).length

  const result = await queue($, { questions: [named('second')] }, 'toolu_q2')
  await clock.settle()

  expect(sentText(result)).toBe('{"queued":["second"]}')
  expect(pendingOpens(seen)).toHaveLength(opened)
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('first'), named('second')], answered: [] }))
  await sendRound(ui)
  await answer
  await ui.unmount()
})

test('a question given back after a refused push while an ask round is held opens no pending pane', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first'), named('second')])
  const opened = pendingOpens(seen).length
  const list = await drawnWithKeys($, true)
  seen.refuse.submit = { drop: 'busy' }

  await pressLabelled(list, 'first-a')
  await clock.settle()

  expect(seen.toasts).toHaveLength(1)
  expect(seen.toasts[0]).toContain('busy')
  expect(pendingOpens(seen)).toHaveLength(opened)
  expect(sentText(await pending($))).toBe(JSON.stringify({ open: [named('first'), named('second')], answered: [] }))
  await list.unmount()
  await sendRound(ui)
  await answer
  await ui.unmount()
})

test('the end of a sent ask round opens the pending pane once with every open question, unfocused and without waiting', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first'), named('second')])
  const opened = pendingOpens(seen).length

  await sendRound(ui)
  const result = await answer
  await clock.settle()

  expect(sentText(result)).toBe(ROUND_SENT)
  expect(pendingOpens(seen)).toHaveLength(opened + 1)
  expect(pendingOpens(seen).at(-1)).toMatchObject({ id: PENDING_PANE_ID, rows: TWO_QUESTIONS_ROWS })
  expect(pendingOpens(seen).at(-1)?.focus).toBeUndefined()
  expect(pendingOpens(seen).at(-1)?.wait).toBeUndefined()
  await ui.unmount()
})

test('a question queued during an ask round is listed when its end opens the pending pane', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first')])
  await queue($, { questions: [named('second')] }, 'toolu_q2')
  await clock.settle()

  await sendRound(ui)
  await answer
  await clock.settle()
  const list = await drawnWithKeys($, false)

  expect(pendingOpens(seen).at(-1)).toMatchObject({ id: PENDING_PANE_ID, rows: TWO_QUESTIONS_ROWS })
  expect(await titlesOf(list)).toEqual(['Title first', 'Title second'])
  await list.unmount()
  await ui.unmount()
})

test('an ask round closed before it is sent opens the pending pane at its end', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first'), named('second')])
  const opened = pendingOpens(seen).length

  seen.closeByPerson(ASK_PANE_ID)
  const result = await answer
  await clock.settle()

  expect(sentText(result)).toBe('{"cancelled":true,"answers":[]}')
  expect(pendingOpens(seen)).toHaveLength(opened + 1)
  await ui.unmount()
})

test('an ask round over an empty queue opens no pending pane at its end and closes none', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [])

  await sendRound(ui)
  const result = await answer
  await clock.settle()

  expect(sentText(result)).toBe(ROUND_SENT)
  expect(pendingOpens(seen)).toHaveLength(0)
  expect(pendingCloses(seen)).toHaveLength(0)
  await ui.unmount()
})

test('a pending pane that cannot close before an ask round tells the owner and the round still runs and returns its answers', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first')] })
  await clock.settle()
  seen.refuse.close = 'no pane to close'

  const answer = ask($, { questions: [question('asked', { recommended: 'b' })] })
  await clock.settle()
  delete seen.refuse.close
  const ui = await $.ui.mount(pane(ASK_PANE_ID))
  await sendRound(ui)

  expect(sentText(await answer)).toBe(ROUND_SENT)
  expect(seen.toasts).toHaveLength(1)
  expect(seen.toasts[0]).toContain('ui.close')
  await ui.unmount()
})

test('a pending pane that cannot open at the end of an ask round tells the owner and leaves the round result as it was', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first')])
  seen.refuse.open = 'no seat for the pane'

  await sendRound(ui)
  const result = await answer
  await clock.settle()

  expect(result.deny).toBeUndefined()
  expect(sentText(result)).toBe(ROUND_SENT)
  expect(seen.toasts).toHaveLength(1)
  // The reason is the engine's own text for the rejected open.
  expect(seen.toasts[0]).toContain('ui.open')
  await ui.unmount()
})

test('an ask call refused because another round is held leaves the pending pane as it was', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first')])
  const opened = pendingOpens(seen).length
  const closed = pendingCloses(seen).length

  const refused = await ask($, { questions: [question('other')] }, 'toolu_b')
  await clock.settle()

  expect(refused.deny).toContain('already open')
  expect(pendingOpens(seen)).toHaveLength(opened)
  expect(pendingCloses(seen)).toHaveLength(closed)
  await sendRound(ui)
  await answer
  await ui.unmount()
})

test('an ask round ended by the turn aborting returns what it returns without a queue, and opens the pending pane once', async ($, on) => {
  const seen = standIn(on)
  // The engine rejects a sleep when the turn's signal aborts; the test kit has no way to abort a call, so the sleep is refused instead.
  on('clock.sleep', () => ({ deny: 'the turn was aborted' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await queue($, { questions: [named('first'), named('second')] })
  const opened = pendingOpens(seen).length
  seen.refuse.undrawn = true

  const result = await ask($, { questions: [question('asked', { recommended: 'b' })] })

  expect(result.deny).toBeUndefined()
  expect(sentText(result)).toBe('{"cancelled":true,"answers":[]}')
  expect(seen.closes.filter(close => close.id === ASK_PANE_ID)).toHaveLength(1)
  expect(pendingOpens(seen)).toHaveLength(opened + 1)
  expect(pendingOpens(seen).at(-1)).toMatchObject({ id: PENDING_PANE_ID, rows: TWO_QUESTIONS_ROWS })
  expect(seen.panes.at(-1)).toBe(`open ${PENDING_PANE_ID}`)
})

test('an ask round whose release of the round fails still opens the pending pane, and the call is denied as before', async ($, on) => {
  let isFailing = false
  on('state.set', { plugin: PLUGIN, key: 'pending' }, (_, e, next) => {
    if (isFailing) return { deny: 'the store is down' }

    return next(e)
  })
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first'), named('second')])
  const opened = pendingOpens(seen).length
  isFailing = true

  seen.closeByPerson(ASK_PANE_ID)
  const result = await answer
  await clock.settle()

  expect(result.deny).toContain('the question round failed: ')
  expect(result.deny).toContain('the store is down')
  expect(pendingOpens(seen)).toHaveLength(opened + 1)
  expect(pendingOpens(seen).at(-1)).toMatchObject({ id: PENDING_PANE_ID, rows: TWO_QUESTIONS_ROWS })
  await ui.unmount()
})

const PENDING_COMMAND = 'pending'
const QUESTION_COMMAND = 'question'
const ONE_PENDING = '1 pending question · /pending'
const TWO_PENDING = '2 pending questions · /pending'
const THREE_PENDING = '3 pending questions · /pending'
const PENDING_OPENED = 'the pending pane is open'
const PENDING_ALREADY_SHOWN = 'the pending pane is already open'
const NO_PENDING_QUESTIONS = 'no questions are pending'
const ROUND_IS_OPEN = 'a question round is open; the pending questions wait for its end'

/** The status line as it stands: the last thing the mod pinned, `undefined` when it cleared the line or pinned nothing. */
const lineOf = (seen: Seen) => seen.statuses.at(-1)

test('the status line counts one open question in the singular', async ($, on) => {
  const { seen } = await session(on, $)

  await queue($, { questions: [named('first')] })

  expect(lineOf(seen)).toBe(ONE_PENDING)
  expect(seen.statuses).toHaveLength(1)
})

test('the status line counts three open questions in the plural', async ($, on) => {
  const { seen } = await session(on, $)

  await queue($, { questions: [named('first'), named('second'), named('third')] })

  expect(lineOf(seen)).toBe(THREE_PENDING)
})

test('a queue call that is refused leaves the status line as it was', async ($, on) => {
  const { seen } = await session(on, $)
  await queue($, { questions: [named('first')] })
  const written = seen.statuses.length

  await queue($, { questions: [named('first')] }, 'toolu_again')

  expect(seen.statuses).toHaveLength(written)
})

test('a pick lowers the count on the status line', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second'), named('third')] })
  const ui = await drawnWithKeys($, true)

  await pressLabelled(ui, 'first-a')
  await clock.settle()

  expect(lineOf(seen)).toBe(TWO_PENDING)
  await ui.unmount()
})

test('a dismissal lowers the count on the status line', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second'), named('third')] })
  const ui = await drawnWithKeys($, true)

  await pressDismiss(ui, 1)
  await clock.settle()

  expect(lineOf(seen)).toBe(TWO_PENDING)
  await ui.unmount()
})

test('a typed answer lowers the count on the status line', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [typed('free'), named('second'), named('third')] })
  const ui = await drawnWithKeys($, true)

  await submitTyped(ui, 0, 'my text')
  await clock.settle()

  expect(lineOf(seen)).toBe(TWO_PENDING)
  await ui.unmount()
})

test('a withdraw lowers the count on the status line', async ($, on) => {
  const { seen } = await session(on, $)
  await queue($, { questions: [named('first'), named('second'), named('third')] })

  await pending($, { withdraw: ['second'] })

  expect(lineOf(seen)).toBe(TWO_PENDING)
})

test('the last question answered clears the status line', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('only')] })
  const ui = await drawnWithKeys($, true)

  await pressLabelled(ui, 'only-a')
  await clock.settle()

  expect(seen.statuses).toEqual([ONE_PENDING, undefined])
  await ui.unmount()
})

test('a question given back after a refused push raises the count on the status line again', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  const ui = await drawnWithKeys($, true)
  seen.refuse.submit = { drop: 'busy' }

  await pressLabelled(ui, 'first-a')
  await clock.settle()

  expect(seen.statuses).toEqual([TWO_PENDING, ONE_PENDING, TWO_PENDING])
  await ui.unmount()
})

test('a kept queue back at the start writes the status line with its count', async ($, on) => {
  const { seen } = await startedOn($, on, KEPT_OPEN)

  expect(lineOf(seen)).toBe(TWO_PENDING)
})

test('a kept queue with no open question at the start leaves no count on the status line', async ($, on) => {
  const { seen } = await startedOn($, on, { questions: [], answered: [given('old', 'a')] })

  expect(lineOf(seen)).toBeUndefined()
  expect(seen.statuses.filter(line => line !== undefined)).toEqual([])
})

test('a session that starts with no open question clears the count a conversation before it left on the status line', async ($, on) => {
  const store = keptStore(on)
  const { seen } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  store.bring({ questions: [] })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(seen.statuses).toEqual([TWO_PENDING, undefined])
})

test('a pending pane that is placed but not drawn is opened again by the pending command, which says it is open', async ($, on) => {
  const { seen, clock } = await session(on, $)
  seen.refuse.undrawnPane = PENDING_PANE_ID
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()

  const result = await typeCommand($, PENDING_COMMAND)

  expect(result.text).toBe(PENDING_OPENED)
  expect(pendingOpens(seen)).toHaveLength(2)
})

test('a pending pane still closes before an ask round when the queue cannot be read', async ($, on) => {
  let isFailing = false
  on('state.get', STORED, async (_, e, next) => {
    if (isFailing) return { deny: 'the store is down' }

    return next(e)
  })
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first')] })
  await clock.settle()
  isFailing = true

  const answer = ask($, { questions: [question('asked', { recommended: 'b' })] })
  await clock.settle()
  const ui = await $.ui.mount(pane(ASK_PANE_ID))

  expect(pendingCloses(seen)).toHaveLength(1)
  await sendRound(ui)
  await answer
  await ui.unmount()
})

test('a /clear clears the status line', async ($, on) => {
  answerEnd(on)
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first')] })
  await clock.settle()

  await $.session.end(ending('clear'))

  expect(seen.statuses).toEqual([ONE_PENDING, undefined])
})

test('a resume leaves the status line as it was', async ($, on) => {
  answerEnd(on)
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first')] })
  await clock.settle()

  await $.session.end(ending('resume'))

  expect(seen.statuses).toEqual([ONE_PENDING])
})

/** Queues the questions, then holds an `ask` round whose pane stays undrawn, so the round pins its own status line. */
async function undrawnRoundOver($: Engine, on: On, queued: object[]) {
  const { seen, clock } = await session(on, $)
  if (queued.length > 0) await queue($, { questions: queued })
  seen.refuse.undrawn = true
  const answer = ask($, { questions: [question('asked', { recommended: 'b' })] })
  await clock.settle()

  return { seen, clock, answer }
}

/** Ends an undrawn round as the person does, by closing its pane, and lets the round notice. */
async function endUndrawnRound(seen: Seen, clock: Awaited<ReturnType<typeof session>>['clock'], answer: Promise<unknown>) {
  seen.closeByPerson(ASK_PANE_ID)
  await clock.advance(250)
  await answer
  await clock.settle()
}

test('a queue call while an ask round is held writes no pending line over the round\'s own', async ($, on) => {
  const { seen, clock, answer } = await undrawnRoundOver($, on, [named('first')])
  const written = seen.statuses.length

  await queue($, { questions: [named('second')] }, 'toolu_q2')
  await clock.settle()

  expect(seen.statuses.slice(written)).toEqual([])
  await endUndrawnRound(seen, clock, answer)
})

test('the end of an ask round writes the count of the open questions after the round clears its own line', async ($, on) => {
  const { seen, clock, answer } = await undrawnRoundOver($, on, [named('first')])
  await queue($, { questions: [named('second')] }, 'toolu_q2')
  await clock.settle()
  const during = seen.statuses.length

  await endUndrawnRound(seen, clock, answer)

  expect(seen.statuses.slice(during)).toEqual([undefined, TWO_PENDING])
})

test('the end of an ask round that left no question open leaves the status line cleared', async ($, on) => {
  const { seen, clock, answer } = await undrawnRoundOver($, on, [named('first')])
  await pending($, { withdraw: ['first'] })
  await clock.settle()

  await endUndrawnRound(seen, clock, answer)

  expect(lineOf(seen)).toBeUndefined()
  expect(seen.statuses.filter(line => line?.includes('/pending') === true)).toEqual([ONE_PENDING])
})

test('an ask round drawn at once takes the old count off the status line, and its end writes it again', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first')])
  await clock.settle()

  expect(lineOf(seen)).toBeUndefined()
  await sendRound(ui)
  await answer
  await clock.settle()

  expect(lineOf(seen)).toBe(ONE_PENDING)
  await ui.unmount()
})

/** Types a command as the person does. */
const typeCommand = ($: Engine, command: string) => $.command.run({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

test('the pending command is registered beside the question command, both to run at once', async ($, on) => {
  const { seen } = await session(on, $)

  expect(seen.commands.map(command => command.name).sort()).toEqual([PENDING_COMMAND, QUESTION_COMMAND])
  expect(seen.commands.every(command => command.immediate === true)).toBe(true)
  expect(seen.commands.every(command => command.description.length > 0)).toBe(true)
})

/** Queues two questions on a surface that draws no pane, so the command finds none standing. */
async function queuedWithoutPane($: Engine, on: On) {
  const { seen, clock } = await session(on, $, ['desktop'])
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()

  return seen
}

test('the pending command with questions open and no pane opens the pending pane with their rows, unfocused', async ($, on) => {
  const seen = await queuedWithoutPane($, on)

  const result = await typeCommand($, PENDING_COMMAND)

  expect(result.text).toBe(PENDING_OPENED)
  expect(pendingOpens(seen)).toHaveLength(1)
  expect(pendingOpens(seen)[0]).toMatchObject({ id: PENDING_PANE_ID, rows: TWO_QUESTIONS_ROWS })
  expect(pendingOpens(seen)[0]?.focus).toBeUndefined()
})

test('the pending command with the pane placed says so and opens no second pane', async ($, on) => {
  const { seen, clock } = await session(on, $)
  await queue($, { questions: [named('first'), named('second')] })
  await clock.settle()
  const opened = pendingOpens(seen).length

  const result = await typeCommand($, PENDING_COMMAND)

  expect(result.text).toBe(PENDING_ALREADY_SHOWN)
  expect(pendingOpens(seen)).toHaveLength(opened)
})

test('the pending command with no question open says so and opens nothing', async ($, on) => {
  const { seen } = await session(on, $)

  const result = await typeCommand($, PENDING_COMMAND)

  expect(result.text).toBe(NO_PENDING_QUESTIONS)
  expect(seen.opens).toHaveLength(0)
})

test('the pending command while an ask round is held says the questions wait for its end and opens no pending pane', async ($, on) => {
  const { seen, clock, answer, ui } = await roundHeldOver($, on, [named('first')])
  const opened = pendingOpens(seen).length

  const result = await typeCommand($, PENDING_COMMAND)

  expect(result.text).toBe(ROUND_IS_OPEN)
  expect(pendingOpens(seen)).toHaveLength(opened)
  await sendRound(ui)
  await answer
  await clock.settle()
  await ui.unmount()
})

test('the pending command whose open is not placed, with no surface attached, says the pane will show once a terminal is attached', async ($, on) => {
  const seen = await queuedWithoutPane($, on)
  seen.refuse.unplaced = true

  const result = await typeCommand($, PENDING_COMMAND)

  expect(result.text).toBe('the pending pane will show once a terminal is attached')
  expect(pendingOpens(seen)).toHaveLength(1)
})

test('the pending command whose open fails says the pane did not open, with the failure', async ($, on) => {
  const seen = await queuedWithoutPane($, on)
  seen.refuse.open = 'no seat for the pane'

  const result = await typeCommand($, PENDING_COMMAND)

  expect(result.text).toContain('the pending pane did not open: ')
  // The reason is the engine's own text for the rejected open.
  expect(result.text).toContain('ui.open')
})
