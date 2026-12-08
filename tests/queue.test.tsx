import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, PaneCloseInput, PaneOpenArgs, PromptSubmitInput, RegisteredToolSpec, RenderSurface } from 'claude-code'

import { parseQueue } from '../core/queue'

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
type Refusals = { open?: string; submit?: { drop: string } | { reject: string } }

type Seen = {
  refuse: Refusals
  opens: PaneOpenArgs[]
  closes: PaneCloseInput[]
  toasts: string[]
  prompts: PromptSubmitInput[]
  tools: RegisteredToolSpec[]
}

/** The engine beneath the mod: it places every pane, ends a wait when its pane closes, and notes the prompts the mod submits without running a turn. */
function standIn(on: On, surfaces: readonly RenderSurface[] = ['terminal']): Seen {
  const seen: Seen = { refuse: {}, opens: [], closes: [], toasts: [], prompts: [], tools: [] }
  const openIds = new Set<string>()
  const waiting = new Map<string, () => void>()

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => {
    seen.tools.push(e)

    return { value: { tool: `mcp__${PLUGIN}__${e.name}` } }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('ui.toast', (_, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.panes', () => ({ value: [...openIds].map(id => ({ id, title: 'Pane', isShown: true, isFocused: false, isPlaced: true })) }))
  on('ui.open', (_, e) => {
    seen.opens.push(e)
    if (seen.refuse.open !== undefined) throw new Error(seen.refuse.open)
    openIds.add(e.id)
    if (e.wait === undefined) return { value: { isPlaced: true } }

    return new Promise(resolve => {
      waiting.set(e.id, () => resolve({ value: { isPlaced: true, origin: { kind: 'plugin' } } }))
    })
  })
  on('ui.close', (_, e) => {
    seen.closes.push(e)
    openIds.delete(e.id)
    waiting.get(e.id)?.()
    waiting.delete(e.id)

    return { value: undefined }
  })
  // Answering without `next` lets nothing enter the session, so no turn runs.
  on('prompt.submit', (_, e) => {
    seen.prompts.push(e)
    const { submit } = seen.refuse
    if (submit !== undefined && 'reject' in submit) throw new Error(submit.reject)
    if (submit !== undefined) return { drop: submit.drop }

    return { text: e.text }
  })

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

/** The question titles the pane lists, in order: the bold text. */
const titlesOf = async (ui: Drawn) => (await ui.findAll({ type: 'Text' })).filter(text => text.props['bold'] === true).map(text => text.text)

const labelsOf = async (ui: Drawn) => (await ui.findAll({ type: 'Button' })).map(button => String(button.props['label']))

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

  expect(seen.tools.map(tool => tool.name).sort()).toEqual(['ask', 'queue'])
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
