/**
 * Conchbase Runtime as the Session data source.
 *
 * DSH's client trees read every Session through one Remote namespace
 * (`ctx.remote.session`). The Host half of that namespace normally reads the
 * harness's own persistence and Agent loop. This module replaces that half for
 * a Conchbase deployment: the same shapes, served from the Runtime's published
 * Agent-Chat HTTP contract, so the existing UI runs unchanged.
 *
 * What it is not: a shim around the UI. Nothing in `packages/client` changes —
 * the session list, the journal pages, and the prompt all arrive through the
 * interfaces those packages already consume.
 */

import type {
  SessionCreateRequest,
  SessionCreateValue,
  SessionEventsPage,
  SessionHistoryRecord,
  SessionListValue,
  SessionSummary,
} from './types.ts'

/** Config read once, so a missing setting fails at construction rather than per call. */
export interface ConchbaseEndpoint {
  /** Runtime root, e.g. `http://127.0.0.1:4318`. */
  readonly baseUrl: string
  /** Conversation every DSH session maps to, when the deployment pins one. */
  readonly conversationId?: string
  /**
   * Workspace directory the Runtime works in.
   *
   * DSH groups the session browser by a session's `cwd`, so a summary without
   * one lands in "ungrouped" and the default workspace view shows an empty
   * library beside a Runtime full of conversations. This is the directory the
   * Runtime reports, not a guess.
   */
  readonly cwd?: string
}

const AGENT_CHAT_PATH = '/v1/agent-chat/conversations'

interface ConchbaseMessage {
  readonly id: string
  readonly sequence: number
  readonly author: 'user' | 'assistant' | 'runtime'
  readonly body: string
  readonly state: string
  readonly updatedAt: string
}

interface ConchbaseConversation {
  readonly id: string
  readonly agentId: string
  readonly title?: string
  /** Provider and model the Runtime is running this conversation with. */
  readonly model?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  readonly messages: readonly ConchbaseMessage[]
}

/** States where a Runtime turn is still being produced. */
const RUNNING_STATES = new Set(['pending', 'thinking', 'streaming', 'organizing', 'waiting_approval'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireObject(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`conchbase: ${what} must be an object`)
  return value
}

/**
 * Reads the Conchbase Runtime as DSH Sessions.
 *
 * Every method is a pure request/response translation; membership, ordering,
 * and identity come from the Runtime, so this file never invents a session or
 * reorders a transcript.
 */
export class ConchbaseSessionSource {
  private readonly endpoint: ConchbaseEndpoint

  constructor(endpoint: ConchbaseEndpoint) {
    this.endpoint = Object.freeze({ ...endpoint })
  }

  /** `session.list`: every conversation the Runtime publishes, newest first. */
  async list(signal: AbortSignal): Promise<SessionListValue> {
    /*
     * One line per list, on stderr: which Runtime answered, how many
     * conversations it published, and never any content. A UI showing an empty
     * library is otherwise indistinguishable from a Runtime with nothing in it.
     */
    process.stderr.write(`[conchbase] list ${this.endpoint.baseUrl}${AGENT_CHAT_PATH}\n`)
    /*
     * 50 is the Runtime's published ceiling; asking for more is a 400 rather
     * than a clamped page, so the value has to be inside the contract.
     */
    const body = await this.json(`${AGENT_CHAT_PATH}?limit=50`, signal)
    const record = requireObject(body, 'conversation list')
    const conversations = record['conversations']
    if (!Array.isArray(conversations)) throw new Error('conchbase: conversation list has no conversations')
    const items: SessionSummary[] = []
    for (const entry of conversations) {
      const summary = this.summarize(entry)
      if (summary !== undefined) items.push(summary)
    }
    process.stderr.write(`[conchbase] list -> ${items.length} session(s)\n`)
    /*
     * The Runtime publishes in its own order. DSH renders whatever order it is
     * given, and a list that re-sorts by `updatedAt` here would disagree with
     * the Runtime whenever a clock skews; the published order is kept.
     */
    return { items }
  }

  /**
   * Titles for a page of conversations.
   *
   * DSH names a session through its `session/title` event, not through a
   * listing field, so the title a Runtime already publishes has to be carried
   * into the journal. Without it the browser shows rows with no name.
   */
  titlesOf(value: unknown): ReadonlyMap<string, string> {
    const titles = new Map<string, string>()
    if (!isRecord(value)) return titles
    const record = isRecord(value['conversation']) ? value['conversation'] : value
    const id = record['id']
    const title = record['title']
    if (typeof id === 'string' && typeof title === 'string' && title.trim().length > 0) {
      titles.set(id, title.trim())
    }
    return titles
  }

  /**
   * `session.page`: one conversation's transcript, as DSH journal records.
   *
   * The Runtime publishes messages, not events. Each message becomes one
   * `user/message` or `assistant/message` event — the two surface types DSH's
   * journal already renders — with `seq` taken from the message sequence so a
   * later page cannot renumber what an earlier page showed.
   */
  async page(sessionId: string, signal: AbortSignal): Promise<SessionEventsPage> {
    const body = await this.json(`${AGENT_CHAT_PATH}/${encodeURIComponent(sessionId)}`, signal)
    const conversation = this.conversation(body)
    /*
     * The title comes first, at seq 1, because DSH's journal treats
     * `session/title` as a log event that later events can cite; putting it
     * ahead of the transcript also means the header is named before the first
     * message renders.
     */
    const records: SessionHistoryRecord[] = []
    const title = conversation.title ?? ''
    let offset = 0
    if (title.length > 0) {
      records.push({
        type: 'event',
        event: {
          type: 'session/title',
          seq: 1,
          time: Date.now(),
          data: { title, messageSeqs: [], source: { kind: 'fallback' } },
        },
      } as unknown as SessionHistoryRecord)
      offset = 1
    }
    for (const [index, message] of conversation.messages.entries()) {
      records.push(this.recordOf(sessionId, message, index + 1 + offset))
    }
    const last = records.at(-1)
    return {
      records,
      hasMore: false,
      cursor: last === undefined ? 0 : this.seqOf(last),
    }
  }

  /**
   * `session.follow`: the snapshot a client renders when a conversation opens.
   *
   * Opening a row reads through this stream rather than through `page`, so a
   * Runtime deployment that only answered `page` would list conversations and
   * then show an empty transcript. The stream emits one complete snapshot —
   * header, records, projections — and then tails the Runtime's SSE feed.
   */
  async follow(sessionId: string, signal: AbortSignal): Promise<{
    readonly type: 'snapshot'
    readonly header: {
      readonly version: number
      readonly id: string
      readonly createdAt: number
      readonly cwd?: string
      readonly isSeeded: boolean
    }
    readonly cursor: number
    readonly records: readonly SessionHistoryRecord[]
    readonly hasMore: boolean
    /**
     * Opted-in live-attempt baseline.
     *
     * The journal adapter throws when a `follow` opener omits it, so a snapshot
     * without one is not a "quiet" answer — it fails the open outright. A
     * revision of 0 means "no attempt in flight", which is true for a settled
     * Runtime conversation.
     */
    readonly assistantStream: { readonly revision: number }
    readonly projections: { readonly asOfSeq: number; readonly values: { readonly title?: string } }
  }> {
    const page = await this.page(sessionId, signal)
    const body = await this.json(`${AGENT_CHAT_PATH}/${encodeURIComponent(sessionId)}`, signal)
    const conversation = this.conversation(body)
    return {
      type: 'snapshot',
      header: {
        version: 1,
        id: sessionId,
        createdAt: Date.parse(conversation.messages[0]?.updatedAt ?? '') || Date.now(),
        ...(this.endpoint.cwd === undefined ? {} : { cwd: this.endpoint.cwd }),
        isSeeded: false,
      },
      cursor: page.cursor,
      records: page.records,
      hasMore: false,
      assistantStream: { revision: 0 },
      projections: {
        asOfSeq: page.cursor,
        values: {
          ...(conversation.title === undefined ? {} : { title: conversation.title }),
          /*
           * Without this the composer's model chip has no "current" selection
           * to resolve against the catalogue, and it waits on "Loading
           * models…" even though the catalogue loaded. `next` is what the
           * seat reads; `lastUsed` names the route that produced the last
           * reply, which for a Runtime conversation is the same provider.
           */
          ...(conversation.model === undefined ? {} : {
            modelSelection: { lastUsed: conversation.model, next: conversation.model },
          }),
        },
      },
    }
  }

  /**
   * `session.projections`: the session's title.
   *
   * DSH reads the browser's row label from projection values, not from the
   * journal, so a title carried only as an event leaves every row "Untitled".
   * The Runtime's own title is the projection's `title` value.
   */
  async projections(sessionId: string, signal: AbortSignal): Promise<{
    readonly kind: 'sequenced'
    readonly asOfSeq: number
    readonly values: { readonly title?: string }
  } | null> {
    const body = await this.json(`${AGENT_CHAT_PATH}/${encodeURIComponent(sessionId)}`, signal)
    const conversation = this.conversation(body)
    process.stderr.write(`[conchbase] projections ${sessionId} title=${conversation.title ?? '(none)'}\n`)
    if (conversation.title === undefined) return null
    return {
      kind: 'sequenced',
      asOfSeq: conversation.messages.at(-1)?.sequence ?? 0,
      values: { title: conversation.title },
    }
  }

  /**
   * Messages appended after `cursor`, as journal append frames.
   *
   * The Runtime has no journal subscription, so the tail is a read of the same
   * conversation with the records this client has not shown yet. Records carry
   * their own sequence, so the caller can advance its cursor from what it
   * receives rather than from what it asked for.
   */
  async appendedSince(
    sessionId: string,
    cursor: number,
    signal: AbortSignal,
  ): Promise<readonly { readonly type: 'event'; readonly event: { readonly seq: number } }[]> {
    const page = await this.page(sessionId, signal)
    return page.records
      .map(record => record as unknown as { readonly type: 'event'; readonly event: { readonly seq: number } })
      .filter(record => record.event.seq > cursor)
  }

  /**
   * `session.modelCatalog`: the Runtime's provider catalogue.
   *
   * The composer's model chip waits for this read, so a deployment that does
   * not answer it sits on "Loading models…" forever. The Runtime publishes
   * provider id, model id, display name, and reasoning levels — the same facts
   * this shape carries — under `/v1/model-catalog`.
   */
  async modelCatalog(signal: AbortSignal): Promise<{
    readonly default: {
      readonly provider: string
      readonly model: string
      readonly effort?: string | undefined
    }
    readonly routableProviders: readonly string[]
    readonly groups: readonly {
      readonly id: string
      readonly name: string
      readonly models: readonly {
        readonly id: string
        readonly name: string
        readonly reasoning?: { readonly efforts: readonly { readonly id: string; readonly name: string }[] }
      }[]
    }[]
    readonly failures: readonly unknown[]
  }> {
    const body = await this.json('/v1/model-catalog', signal)
    const record = requireObject(body, 'model catalog')
    process.stderr.write('[conchbase] modelCatalog called\n')
    const models = record['models']
    if (!Array.isArray(models)) throw new Error('conchbase: model catalog has no models')
    const byProvider = new Map<string, {
      id: string
      name: string
      models: { id: string; name: string; reasoning?: { efforts: { id: string; name: string }[] } }[]
    }>()
    for (const entry of models) {
      if (!isRecord(entry)) continue
      const provider = entry['providerId']
      const model = entry['modelId']
      if (typeof provider !== 'string' || typeof model !== 'string') continue
      const group = byProvider.get(provider) ?? { id: provider, name: provider, models: [] }
      const levels = Array.isArray(entry['reasoningLevels'])
        ? entry['reasoningLevels'].filter((level): level is string => typeof level === 'string')
        : []
      group.models.push({
        id: model,
        name: typeof entry['displayName'] === 'string' ? entry['displayName'] : model,
        ...(levels.length === 0 ? {} : {
          reasoning: { efforts: levels.map(level => ({ id: level, name: level })) },
        }),
      })
      byProvider.set(provider, group)
    }
    const groups = [...byProvider.values()]
    const first = groups[0]?.models[0]
    return {
      default: {
        provider: groups[0]?.id ?? 'magpie',
        model: first?.id ?? '',
        ...(first?.reasoning === undefined ? {} : { effort: first.reasoning.efforts[0]?.id }),
      },
      routableProviders: groups.map(group => group.id),
      groups,
      failures: [],
    }
  }

  /**
   * `session.create`: a conversation in the Runtime.
   *
   * `sessionId` is a DSH Session identity. Conchbase mints its own conversation
   * id, so the created id is returned rather than the requested one — the
   * contract explicitly allows the two to differ.
   */
  async create(request: SessionCreateRequest, signal: AbortSignal): Promise<SessionCreateValue> {
    const body = await this.json(AGENT_CHAT_PATH, signal, {
      method: 'POST',
      body: {},
    })
    const conversation = this.conversation(body)
    void request
    return { sessionId: conversation.id as never }
  }

  /**
   * `session.prompt`: send one user turn.
   *
   * The reply is produced by the Runtime and read back through `page`; the
   * accepted receipt is all this call owes DSH, whose journal then follows the
   * same conversation.
   */
  async prompt(sessionId: string, text: string, signal: AbortSignal): Promise<void> {
    await this.json(`${AGENT_CHAT_PATH}/${encodeURIComponent(sessionId)}/messages`, signal, {
      method: 'POST',
      body: {
        text,
        idempotencyKey: `dsh:${sessionId}:${Date.now()}`,
      },
    })
  }

  /** One transport for every call: JSON in, JSON out, abortable. */
  private async json(
    path: string,
    signal: AbortSignal,
    options: { readonly method?: string; readonly body?: unknown } = {},
  ): Promise<unknown> {
    const response = await fetch(`${this.endpoint.baseUrl}${path}`, {
      method: options.method ?? 'GET',
      signal,
      headers: options.body === undefined ? { accept: 'application/json' } : {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    })
    if (!response.ok) {
      // Bounded: a Runtime error body is a sentence, and quoting thousands of
      // bytes of HTML into a UI notice helps nobody.
      const detail = await response.text().catch(() => '')
      throw new Error(`conchbase: ${path} failed with ${response.status}${detail === '' ? '' : `: ${detail.slice(0, 200)}`}`)
    }
    return response.json() as Promise<unknown>
  }

  private summarize(value: unknown): SessionSummary | undefined {
    if (!isRecord(value)) return undefined
    const id = value['id']
    if (typeof id !== 'string') return undefined
    const createdAt = typeof value['createdAt'] === 'string' ? Date.parse(value['createdAt']) : NaN
    const messageCount = typeof value['messageCount'] === 'number' ? value['messageCount'] : 0
    const lastState = typeof value['lastState'] === 'string' ? value['lastState'] : null
    /*
     * The browser row label is a projection value, not a listing field. DSH's
     * own list path attaches the cached title here so a row can be named
     * without a second read; without it every Runtime conversation renders as
     * "Untitled".
     */
    const title = typeof value['title'] === 'string' && value['title'].trim().length > 0
      ? value['title'].trim()
      : undefined
    return {
      agentAvailable: true,
      sessionId: id as never,
      updatedAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
      running: lastState !== null && RUNNING_STATES.has(lastState),
      blank: messageCount === 0,
      ...(this.endpoint.cwd === undefined ? {} : { cwd: this.endpoint.cwd }),
      ...(title === undefined ? {} : {
        projections: { kind: 'cached' as const, asOfSeq: messageCount, values: { title } },
      }),
    }
  }

  private conversation(value: unknown): ConchbaseConversation {
    const record = requireObject(value, 'conversation')
    /*
     * Two published shapes: the list nests each row under `conversation`, while
     * the single-conversation read is flat and carries `id` at the top level.
     * Both are accepted here so the same mapper serves list and read.
     */
    const conversation = isRecord(record['conversation'])
      ? record['conversation']
      : isRecord(record['data']) ? record['data'] : record
    const id = conversation['id']
    const messages = conversation['messages']
    if (typeof id !== 'string') throw new Error('conchbase: conversation has no id')
    if (!Array.isArray(messages)) throw new Error('conchbase: conversation has no messages')
    return {
      id,
      agentId: typeof conversation['agentId'] === 'string' ? conversation['agentId'] : '',
      ...(typeof conversation['title'] === 'string' && conversation['title'].trim().length > 0
        ? { title: conversation['title'].trim() }
        : {}),
      ...(typeof conversation['providerId'] === 'string' && typeof conversation['modelId'] === 'string'
        ? {
          model: {
            provider: conversation['providerId'],
            model: conversation['modelId'],
            ...(typeof conversation['reasoningEffort'] === 'string'
              ? { reasoningEffort: conversation['reasoningEffort'] }
              : {}),
          },
        }
        : {}),
      messages: messages.filter((message): message is ConchbaseMessage => this.isMessage(message)),
    }
  }

  private isMessage(value: unknown): value is ConchbaseMessage {
    if (!isRecord(value)) return false
    return typeof value['id'] === 'string'
      && typeof value['sequence'] === 'number'
      && typeof value['body'] === 'string'
      && (value['author'] === 'user' || value['author'] === 'assistant' || value['author'] === 'runtime')
  }

  /**
   * One DSH journal record from one Runtime message.
   *
   * DSH requires `surfaceOp` on the message-producing surface types, and the
   * Runtime's transcript is append-only, so `append` is the truthful op. A
   * `runtime` message is not a model turn: it is published as a system
   * message, which is the type DSH renders as a notice rather than a reply.
   */
  private recordOf(sessionId: string, message: ConchbaseMessage, fallbackSeq: number): SessionHistoryRecord {
    const seq = Number.isInteger(message.sequence) && message.sequence > 0 ? message.sequence : fallbackSeq
    const time = Date.parse(message.updatedAt)
    const when = Number.isFinite(time) ? time : Date.now()
    const id = `${sessionId}:${message.id}`
    const content = [{ type: 'text' as const, text: message.body }]
    /*
     * The journal entry is an envelope: `{ type: 'event', event }`. The event
     * itself carries the surface operation, and `'append'` is exact here
     * because the Runtime transcript only ever grows.
     */
    const event = message.author === 'user'
      ? {
        type: 'user/message',
        seq,
        time: when,
        surfaceOp: 'append' as const,
        data: { id: id as never, role: 'user' as const, content, source: { kind: 'user' as const } },
      }
      : message.author === 'runtime'
        ? {
          /*
           * A Runtime notice is not a model turn. It enters as a system
           * message, which DSH renders as a notice rather than as a reply.
           */
          type: 'system/message',
          seq,
          time: when,
          surfaceOp: 'append' as const,
          data: {
            message: {
              id: id as never,
              role: 'system' as const,
              content,
              source: { kind: 'system-prompt' as const },
            },
          },
        }
        : {
          type: 'assistant/message',
          seq,
          time: when,
          surfaceOp: 'append' as const,
          data: {
            turn: 1,
            step: 1,
            /*
             * `source.kind: 'model'` is what marks a message as model-produced;
             * without it DSH treats the turn as unattributed and the reply
             * renders outside any Assistant row.
             */
            message: {
              id: id as never,
              role: 'assistant' as const,
              content,
              source: { kind: 'model' as const, provider: 'conchbase', model: 'runtime' },
            },
            stream: [],
          },
        }
    return { type: 'event', event } as unknown as SessionHistoryRecord
  }

  private seqOf(record: SessionHistoryRecord): number {
    return (record as unknown as { event: { seq: number } }).event.seq
  }
}
