import { describe, expect, it } from 'vitest'
import { ConchbaseSessionSource } from '../src/conchbase-client.ts'

/**
 * The Runtime publishes messages, not journal events. These tests pin the
 * translation: one Turn per user message, one Step per reply, notices collapsed,
 * and a live reply streamed before its settlement.
 */

type Wire = { id: string; sequence: number; author: string; body: string; state: string; updatedAt: string }

function sourceFor(messages: Wire[], title = '你好') {
  const fetchImpl: typeof globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.endsWith('/v1/agent-chat/conversations/chat_1')) {
      return json({ id: 'chat_1', agentId: 'boss-agent', title, messages })
    }
    return json({ error: 'not found' }, 404)
  }
  const source = new ConchbaseSessionSource({ baseUrl: 'http://runtime.test', fetch: fetchImpl })
  return { source, fetchImpl }
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

describe('Conchbase transcript planning', () => {
  it('gives each user message its own Turn and each reply its own Step', async () => {
    const messages: Wire[] = [
      message(1, 'user', '你好'),
      message(2, 'assistant', '你好！有什么可以帮你？'),
      message(3, 'user', '看看进度'),
      message(4, 'assistant', '目前一个项目在跑。'),
      message(5, 'user', '回复两个字：收到'),
      message(6, 'assistant', '收到'),
    ]
    const page = await plan(messages)
    const turns = page.filter(event => event.type === 'turn/start').map(event => event.data.turn)
    expect(turns).toEqual([1, 2, 3])
    const settled = page.filter(event => event.type === 'assistant/message')
    expect(settled.map(event => [
      event.data.turn,
      event.data.step,
      event.data.message?.content[0]?.text,
    ]))
      .toEqual([
        [1, 1, '你好！有什么可以帮你？'],
        [2, 1, '目前一个项目在跑。'],
        [3, 1, '收到'],
      ])
    // Every Turn closes, so the last transcript is not left "running".
    expect(page.at(-1)?.type).toBe('turn/end')
    // Sequences are dense and monotonically increasing from 1.
    expect(page.map(event => event.seq)).toEqual(page.map((_, index) => index + 1))
  })

  it('keeps Runtime notices as collapsed notice rows, not model replies', async () => {
    const messages: Wire[] = [
      message(1, 'user', '开个项目'),
      message(2, 'runtime', '项目 project_alpha：员工已完成检索。'),
      message(3, 'assistant', '做好了。'),
    ]
    const page = await plan(messages)
    const notice = page.find(event => event.type === 'user/message' && event.data.id === 'chat_1:m2')
    expect(notice?.data.source).toMatchObject({ kind: 'runtime-notice', form: 'notice' })
    expect(notice?.data.source?.['summary']).toBe('项目 project_alpha：员工已完成检索。')
    expect(page.filter(event => event.type === 'assistant/message')).toHaveLength(1)
  })

  it('holds a live reply out of the durable transcript and reports its coordinates', async () => {
    const messages: Wire[] = [
      message(1, 'user', '你好'),
      message(2, 'assistant', '正在想', 'streaming'),
    ]
    const { source } = sourceFor(messages)
    const page = await source.page('chat_1', AbortSignal.timeout(5_000))
    const types = page.records.map(record => record.event.type)
    expect(types).not.toContain('assistant/message')
    expect(types).toContain('step/start')
    const live = await source.pendingAssistant('chat_1', AbortSignal.timeout(5_000))
    expect(live).toEqual({ messageId: 'm2', body: '正在想', turn: 1, step: 1 })
  })

  it('reports the opening cursor as the last planned sequence', async () => {
    const messages: Wire[] = [message(1, 'user', '你好'), message(2, 'assistant', '在')]
    const { source } = sourceFor(messages)
    const snapshot = await source.follow('chat_1', AbortSignal.timeout(5_000))
    expect(snapshot.cursor).toBe(snapshot.records.at(-1)?.event.seq)
    expect(snapshot.projections.values.title).toBe('你好')
    expect((snapshot.projections.values as { modelSelection?: unknown }).modelSelection).toBeUndefined()
  })
})

function message(sequence: number, author: string, body: string, state = 'replied'): Wire {
  return { id: `m${sequence}`, sequence, author, body, state, updatedAt: '2026-11-28T10:00:00.000Z' }
}

async function plan(messages: Wire[]) {
  const { source } = sourceFor(messages)
  const page = await source.page('chat_1', AbortSignal.timeout(5_000))
  return page.records.map(record => record.event as unknown as {
    type: string
    seq: number
    data: Record<string, unknown> & {
      turn?: number
      step?: number
      id?: string
      source?: Record<string, unknown>
      message?: { content: { text: string }[] }
    }
  })
}
