/** One option of a stored question. */
export type StoredOption = { id: string; label: string; description?: string }

/** One question of a stored round, as the model asked it. */
export type StoredQuestion = { id: string; title: string; context?: string; options: StoredOption[]; recommended?: string }

/** One question of the pending queue: as a round's, but its options are optional; without them the owner types the answer. */
export type StoredQueuedQuestion = Omit<StoredQuestion, 'options'> & { options?: StoredOption[] }

/** The option the owner chose or accepted for one question. */
export type StoredAnswer = { id: string; choice: string }

/** The round the pane is paging through and what the owner has done on it. */
export type PendingRound = {
  /** The tool call that holds the round open. */
  callId: string
  round: { title?: string; questions: StoredQuestion[] }
  /** The page shown: a question's index, or the number of questions for the summary. */
  page: number
  /** The options the owner chose or accepted, one per question at most. */
  given: StoredAnswer[]
  /** The option under the cursor on the page shown, by position; absent in a round stored before the cursor, which then stands on the page's start option. */
  cursor?: number
  /** The pages shown at least once. */
  opened: number[]
  /** Present once the owner sent the round from the summary. */
  isSending?: true
}

/** An answer that reached the model: the option picked, the text typed, or the dismissal. */
export type StoredGiven = { id: string; choice: string } | { id: string; text: string } | { id: string; dismissed: true }

/** The questions the model queued that the owner has not answered, in the order they were queued, where the cursor stands among all their options, and the answers that reached the model. */
export type PendingQueue = {
  questions: StoredQueuedQuestion[]
  /** The answers that reached the model, oldest first, the 100 most recent; absent in a queue stored before the record, which reads as none. */
  answered?: StoredGiven[]
  /** The option under the cursor, counted across every open question's options in order; absent while no question is open and in a queue stored before the cursor, which then stands on the first question's start option. */
  cursor?: number
}

declare module 'claude-code' {
  interface PluginState {
    'question-round': { pending: Shaped<{ current?: PendingRound }>; queue: Shaped<PendingQueue> }
  }
}
