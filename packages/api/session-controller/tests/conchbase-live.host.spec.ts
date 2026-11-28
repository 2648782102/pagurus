import { describe, expect, it } from 'vitest'
import { ConchbaseLiveTail } from '../src/conchbase-live.ts'

/**
 * One Runtime reply is one growing body. These tests pin the frames that turn
 * it into typing: dense revisions, dense chunk indices, one attempt per
 * message, and a settlement that closes the attempt by its seq.
 */

const pending = (body: string, messageId = 'm1') => ({ messageId, body, turn: 2, step: 1 })

describe('Conchbase live tail', () => {
  it('opens one attempt per message and streams only the appended suffix', () => {
    const tail = new ConchbaseLiveTail(7)
    const start = tail.accept(pending('你'), 1)
    // The opening carries the attempt's identity and whatever text already exists.
    expect(start[0]).toMatchObject({
      type: 'start', attemptId: 'm1', revision: 1, startedAfterSeq: 7, turn: 2, step: 1,
    })
    expect(start[1]).toMatchObject({ type: 'chunk', revision: 2, index: 0, chunk: { text: '你' } })

    const first = tail.accept(pending('你好'), 2)
    expect(first[0]).toMatchObject({
      type: 'chunk', revision: 3, index: 1, chunk: { type: 'text-delta', index: 0, text: '好' },
    })
    const second = tail.accept(pending('你好！'), 3)
    expect(second[0]).toMatchObject({ type: 'chunk', revision: 4, index: 2, chunk: { text: '！' } })
  })

  it('emits nothing when a read brought no new text', () => {
    const tail = new ConchbaseLiveTail(0)
    tail.accept(pending('在'), 1)
    expect(tail.accept(pending('在'), 2)).toEqual([])
  })

  it('replays a body that no longer extends the streamed prefix', () => {
    const tail = new ConchbaseLiveTail(0)
    tail.accept(pending('很长的一段'), 1)
    const frames = tail.accept(pending('重来'), 2)
    expect(frames[0]).toMatchObject({ chunk: { text: '重来' }, index: 1 })
  })

  it('closes the attempt against the durable settlement seq', () => {
    const tail = new ConchbaseLiveTail(0)
    tail.accept(pending('好'), 1)
    const terminal = tail.settle(19, 'assistant/message')
    expect(terminal).toMatchObject({
      type: 'end', attemptId: 'm1', revision: 3, index: 1,
      outcome: { kind: 'committed', eventType: 'assistant/message', seq: 19 },
    })
    expect(tail.attempt).toBeUndefined()
    // A second settlement has nothing left to close.
    expect(tail.settle(20, 'assistant/message')).toBeUndefined()
  })

  it('starts a second reply as a new attempt with fresh indices', () => {
    const tail = new ConchbaseLiveTail(0)
    tail.accept(pending('第一段', 'm1'), 1)
    tail.settle(10, 'assistant/message')
    // m1: start(1) + chunk(2) + end(3); m2 resumes at revision 4.
    const frames = tail.accept(pending('第二段', 'm2'), 2)
    expect(frames[0]).toMatchObject({ type: 'start', attemptId: 'm2', revision: 4 })
    expect(tail.accept(pending('第二段。', 'm2'), 3)[0]).toMatchObject({ index: 1, revision: 6 })
  })

  it('keeps revisions dense across attempts, because the client rejects a gap', () => {
    const tail = new ConchbaseLiveTail(0)
    const revisions = [0, 1, 2, 3, 4, 5].flatMap((step) => {
      const body = 'x'.repeat(step + 1)
      return tail.accept(pending(body, step < 3 ? 'm1' : 'm2'), step).map(frame => frame.revision)
    })
    expect(revisions).toEqual(revisions.map((_, index) => index + 1))
  })
})
