import { expect, test } from 'claude-code/testing'

import { acceptedAnswers, givenAnswers, parseRound, resultText, selectedChoice } from '../core/round'
import type { Answer, Question, Round } from '../core/round'

const options = (...ids: string[]) => ids.map(id => ({ id, label: `Option ${id}` }))

const question = (overrides: Partial<Question> = {}): Question => ({
  id: 'q1',
  title: 'Which way?',
  options: options('a', 'b'),
  ...overrides,
})

const roundOf = (...questions: Question[]): Round => ({ questions })

/** The first violation a round of this shape reports, or `undefined` when it parses. */
const violation = (input: unknown) => {
  const parsed = parseRound(input)

  return parsed.isValid ? undefined : parsed.field
}

test('a round of one question with two to six options parses and is returned as given', () => {
  for (const count of [2, 3, 6]) {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'].slice(0, count)
    const input = { title: 'Plan', questions: [question({ options: options(...ids), recommended: 'b' })] }
    const parsed = parseRound(input)

    expect(parsed.isValid).toBe(true)
    expect(parsed.isValid ? parsed.round : undefined).toEqual(input)
  }
})

test('a round without a title parses', () => {
  expect(parseRound(roundOf(question())).isValid).toBe(true)
})

test('an invalid round names the first field that breaks the contract', () => {
  const cases: Array<[string, unknown, string]> = [
    ['one option', roundOf(question({ options: options('a') })), 'questions[0].options'],
    ['seven options', roundOf(question({ options: options('a', 'b', 'c', 'd', 'e', 'f', 'g') })), 'questions[0].options'],
    ['no questions', { questions: [] }, 'questions'],
    ['questions missing', {}, 'questions'],
    ['questions not a list', { questions: 'q1' }, 'questions'],
    ['duplicate question id', roundOf(question(), question({ title: 'Second' })), 'questions[1].id'],
    ['duplicate option id', roundOf(question({ options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'Again' }] })), 'questions[0].options[1].id'],
    ['recommended naming no option', roundOf(question({ recommended: 'zzz' })), 'questions[0].recommended'],
    ['missing question title', roundOf({ id: 'q1', options: options('a', 'b') } as unknown as Question), 'questions[0].title'],
    ['empty question id', roundOf(question({ id: '' })), 'questions[0].id'],
    ['missing option label', roundOf(question({ options: [{ id: 'a' }, { id: 'b', label: 'B' }] as unknown as Question['options'] })), 'questions[0].options[0].label'],
    ['title not a string', { title: 7, questions: [question()] }, 'title'],
    ['input not an object', 'a round', 'round'],
    ['input null', null, 'round'],
    ['input a list', [question()], 'round'],
  ]

  for (const [name, input, field] of cases) expect(violation(input), name).toBe(field)
})

test('a violation carries a message that says what is wrong', () => {
  const parsed = parseRound(roundOf(question({ options: options('a') })))

  expect(parsed.isValid).toBe(false)
  expect(parsed.isValid ? '' : parsed.message).toMatch(/at least 2/)
})

test('ids that look like numbers, carry spaces or collide with object members come back verbatim', () => {
  const ids = ['1', 'a b', '__proto__', 'constructor', '01']
  const round = roundOf(question({ id: '1', options: options(...ids), recommended: '__proto__' }), question({ id: '__proto__' }))
  const parsed = parseRound(round)

  expect(parsed.isValid).toBe(true)
  const given: Answer[] = [{ id: '__proto__', choice: 'b' }]
  expect(givenAnswers(round, given)).toEqual(given)
  expect(selectedChoice(round.questions[0] as Question, given)).toBe('__proto__')
})

test('the schema stays open to fields a later version adds', () => {
  const input = { questions: [{ ...question(), context: 'more', options: [{ id: 'a', label: 'A', example: 'e' }, { id: 'b', label: 'B' }] }] }

  expect(parseRound(input).isValid).toBe(true)
})

test('a choice the owner gave wins over the recommendation, which stands alone otherwise', () => {
  const asked = question({ recommended: 'a' })

  expect(selectedChoice(asked, [{ id: 'q1', choice: 'b' }])).toBe('b')
  expect(selectedChoice(asked, [])).toBe('a')
  expect(selectedChoice(question(), [])).toBeUndefined()
  expect(selectedChoice(asked, [{ id: 'other', choice: 'b' }])).toBe('a')
})

test('the answers given so far come back in question order and hold nothing the owner did not give', () => {
  const round = roundOf(question({ id: 'q1', recommended: 'a' }), question({ id: 'q2' }), question({ id: 'q3', recommended: 'b' }))

  expect(givenAnswers(round, [{ id: 'q3', choice: 'a' }, { id: 'q2', choice: 'b' }])).toEqual([
    { id: 'q2', choice: 'b' },
    { id: 'q3', choice: 'a' },
  ])
  expect(givenAnswers(round, [])).toEqual([])
})

test('sending counts a standing recommendation and refuses a question left without an answer', () => {
  const round = roundOf(question({ id: 'q1', recommended: 'a' }), question({ id: 'q2' }), question({ id: 'q3', recommended: 'b' }))

  expect(acceptedAnswers(round, [{ id: 'q3', choice: 'a' }])).toEqual({ isComplete: false, unanswered: ['q2'] })
  expect(acceptedAnswers(round, [{ id: 'q3', choice: 'a' }, { id: 'q2', choice: 'b' }])).toEqual({
    isComplete: true,
    answers: [
      { id: 'q1', choice: 'a' },
      { id: 'q2', choice: 'b' },
      { id: 'q3', choice: 'a' },
    ],
  })
})

test('the result serializes with the cancelled flag first and the answers in order', () => {
  expect(resultText({ cancelled: false, answers: [{ id: 'q1', choice: 'b' }, { id: 'q2', choice: 'a' }] })).toBe(
    '{"cancelled":false,"answers":[{"id":"q1","choice":"b"},{"id":"q2","choice":"a"}]}',
  )
  expect(resultText({ cancelled: true, answers: [] })).toBe('{"cancelled":true,"answers":[]}')
})
