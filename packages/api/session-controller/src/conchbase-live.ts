/**
 * Live presentation for one Runtime reply.
 *
 * A Runtime message is published as one growing body, not as deltas, so
 * "streaming" is the difference between two reads. This module owns that
 * difference and nothing else: it turns successive snapshots of one message
 * into the dense Assistant frames the journal adapter validates, and closes the
 * attempt against the durable settlement that supersedes it.
 *
 * Kept out of the Host method so the ordering rules — dense revisions, dense
 * chunk indices, one attempt per message, settlement before termination — can
 * be tested without a transport.
 */
import type { SessionAssistantStreamFrame } from './types.ts'

/** One read of the message the Runtime is still producing. */
export interface LivePending {
  readonly messageId: string
  readonly body: string
  readonly turn: number
  readonly step: number
}

/**
 * Fold successive live reads of one reply into Assistant frames.
 *
 * An instance lives for one `follow` generation. `revision` is dense across
 * every frame the generation emits, because the client rejects a skipped
 * revision; `index` is dense within one attempt, because the client rejects a
 * skipped chunk.
 */
export class ConchbaseLiveTail {
  private attemptId: string | undefined
  private nextIndex = 0
  private streamed = ''
  private revision = 0

  /** @param startedAfterSeq - durable cursor the attempt opened after. */
  constructor(private readonly startedAfterSeq: number) {}

  /** The message currently being streamed, if any. */
  get attempt(): string | undefined {
    return this.attemptId
  }

  /**
   * Accept one live read.
   * @param pending - the message and the text the Runtime has produced so far.
   * @param now - timestamp for the chunk frame.
   * @returns frames to publish, in order; empty when nothing new arrived.
   */
  accept(pending: LivePending, now: number): readonly SessionAssistantStreamFrame[] {
    if (pending.messageId !== this.attemptId) {
      this.attemptId = pending.messageId
      this.nextIndex = 0
      this.streamed = ''
      const opening = this.frame({
        type: 'start',
        attemptId: pending.messageId,
        startedAfterSeq: this.startedAfterSeq,
        turn: pending.turn,
        step: pending.step,
      })
      /*
       * A conversation opened while the Runtime is mid-reply has text already.
       * Replaying it as the attempt's first chunk means the reader sees the
       * partial answer immediately instead of an empty row until the next poll.
       */
      const carried = pending.body === '' ? [] : this.chunks(pending.body, now)
      return [opening, ...carried]
    }
    /*
     * A Runtime body only grows, but a restart or a re-plan can publish a shorter
     * one. Sending a negative slice would corrupt the client's text, so a body
     * that no longer extends what was sent is streamed whole as a fresh delta.
     */
    const delta = pending.body.startsWith(this.streamed)
      ? pending.body.slice(this.streamed.length)
      : pending.body
    return delta === '' ? [] : this.chunks(delta, now)
  }

  /** One text chunk at the next dense index, and the streamed prefix advanced past it. */
  private chunks(delta: string, now: number): readonly SessionAssistantStreamFrame[] {
    const frame = this.frame({
      type: 'chunk',
      attemptId: this.attemptId,
      index: this.nextIndex,
      time: now,
      chunk: { type: 'text-delta', index: 0, text: delta },
    })
    this.nextIndex += 1
    this.streamed += delta
    return [frame]
  }

  /**
   * Close the attempt against its durable settlement.
   * @param seq - seq of the settled message.
   * @param eventType - the settled event's type.
   * @returns the terminal frame, or undefined when no attempt is open.
   */
  settle(seq: number, eventType: 'assistant/message' | 'assistant/attempt'): SessionAssistantStreamFrame | undefined {
    if (this.attemptId === undefined) return undefined
    const frame = this.frame({
      type: 'end',
      attemptId: this.attemptId,
      index: this.nextIndex,
      outcome: { kind: 'committed', eventType, seq },
    })
    this.attemptId = undefined
    this.streamed = ''
    return frame
  }

  /** Stamp the next dense revision onto one frame's body. */
  private frame(body: Record<string, unknown>): SessionAssistantStreamFrame {
    this.revision += 1
    return { ...body, revision: this.revision } as SessionAssistantStreamFrame
  }
}
