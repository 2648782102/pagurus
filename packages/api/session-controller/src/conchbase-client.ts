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
  /**
   * Transport seam, defaulting to the platform fetch.
   *
   * Translation is exercised against a published document, not a live Runtime;
   * the seam keeps the tests honest about which HTTP calls the mapper makes.
   */
  readonly fetch?: typeof globalThis.fetch
}

const AGENT_CHAT_PATH = '/v1/agent-chat/conversations'

/**
 * Same-origin path the Boss board reads.
 *
 * The board is served by this Host and the Runtime is a separate loopback
 * origin, so the Host forwards the one projection read. Keeping the path here
 * — beside the Runtime calls it forwards — means the client and the Host can
 * never disagree about which document is published.
 */
export const BOSS_COMMAND_PATH = '/v1/boss-command'

/**
 * Same-origin path the board writes a decision to.
 *
 * The answer settles one request and changes the organization, so it is a
 * separate route: a GET that mutated would be retried by every intermediary and
 * prefix cache on the way.
 */
export const BOSS_ANSWER_PATH = '/v1/boss-command/attention'

interface ConchbaseMessage {
  readonly id: string
  readonly sequence: number
  readonly author: 'user' | 'assistant' | 'runtime'
  readonly body: string
  readonly state: string
  readonly updatedAt: string
}

/** One row of the Runtime's conversation list. */
interface ConchbaseSummary {
  readonly id: string
  readonly title?: string
  readonly createdAt?: string
  readonly messageCount?: number
  readonly unread?: boolean
  readonly lastState?: string | null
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
  private readonly transport: typeof globalThis.fetch

  constructor(endpoint: ConchbaseEndpoint) {
    this.endpoint = Object.freeze({ ...endpoint })
    this.transport = endpoint.fetch ?? globalThis.fetch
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
   * The Runtime publishes messages, not events, so this file builds the journal
   * DSH renders. The shape matters:
   *
   * - One user message and the replies to it form one Turn, with one Step per
   *   assistant message. The first version gave every message `turn: 1, step: 1`
   *   and the client's per-Turn node store overwrote each reply with the next, so
   *   a long conversation showed only its last answer.
   * - A trailing assistant message that is still being produced contributes its
   *   Turn and Step but no `assistant/message`; the follow loop streams its text
   *   and the settlement arrives when the Runtime finishes.
   * - A Runtime notice (a worker report, a project close-out) is an untrusted
   *   system sentence, not a model turn: it becomes a `user/message` carrying the
   *   `notice` form so the transcript shows a collapsed notice row.
   */
  async page(sessionId: string, signal: AbortSignal): Promise<SessionEventsPage> {
    const conversation = await this.read(sessionId, signal)
    const plan = planConversation(conversation)
    return {
      records: plan.events.map(event => ({ type: 'event', event }) as unknown as SessionHistoryRecord),
      hasMore: false,
      cursor: plan.events.at(-1)?.seq ?? 0,
    }
  }

  /**
   * `session.follow`: the snapshot a client renders when a conversation opens.
   *
   * Opening a row reads through this stream rather than through `page`, so a
   * Runtime deployment that only answered `page` would list conversations and
   * then show an empty transcript. The stream emits one complete snapshot —
   * header, records, projections — and then the caller tails the Runtime.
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
     * revision of 0 means "no attempt in flight", which holds for a settled
     * Runtime conversation.
     */
    readonly assistantStream: { readonly revision: number }
    readonly projections: { readonly asOfSeq: number; readonly values: { readonly title?: string; readonly modelSelection?: unknown } }
    /** The assistant message the Runtime is still producing, when there is one. */
    readonly pending: PendingAssistant | undefined
  }> {
    const conversation = await this.read(sessionId, signal)
    const plan = planConversation(conversation)
    const records = plan.events.map(event => ({ type: 'event', event }) as unknown as SessionHistoryRecord)
    return {
      type: 'snapshot',
      header: {
        version: 1,
        id: sessionId,
        createdAt: Date.parse(conversation.messages[0]?.updatedAt ?? '') || Date.now(),
        ...(this.endpoint.cwd === undefined ? {} : { cwd: this.endpoint.cwd }),
        isSeeded: false,
      },
      cursor: plan.events.at(-1)?.seq ?? 0,
      records,
      hasMore: false,
      assistantStream: { revision: 0 },
      pending: plan.pending,
      projections: {
        asOfSeq: plan.events.at(-1)?.seq ?? 0,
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
    const conversation = await this.read(sessionId, signal)
    process.stderr.write(`[conchbase] projections ${sessionId} title=${conversation.title ?? '(none)'}\n`)
    if (conversation.title === undefined) return null
    return {
      kind: 'sequenced',
      asOfSeq: conversation.messages.at(-1)?.sequence ?? 0,
      values: { title: conversation.title },
    }
  }

  /**
   * The live text of a Runtime assistant message, read fresh on every poll.
   *
   * The Runtime publishes each message as one growing body rather than as
   * deltas, so "streaming" is a diff of two reads. This returns undefined once
   * the message settles; the caller then reads the durable settlement instead.
   */
  async pendingAssistant(
    sessionId: string,
    signal: AbortSignal,
  ): Promise<PendingAssistant | undefined> {
    return planConversation(await this.read(sessionId, signal)).pending
  }

  /**
   * Journal records the Runtime published after `cursor`.
   *
   * The Runtime has no journal subscription, so the tail is a read of the same
   * conversation with the records this client has not shown yet. Terms carry
   * their own sequence, so the caller advances its cursor from what it
   * receives rather than from what it asked for. The planner is deterministic
   * over the message prefix, so the sequences already shown keep their numbers.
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

  /** One conversation read; every transcript method starts here. */
  private async read(sessionId: string, signal: AbortSignal): Promise<ConchbaseConversation> {
    const body = await this.json(`${AGENT_CHAT_PATH}/${encodeURIComponent(sessionId)}`, signal)
    return this.conversation(body)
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

  /**
   * The Runtime's organization projection, forwarded as published.
   *
   * This is a pass-through, not a translation: the board and the Boss share one
   * vocabulary, and re-shaping here would create a second contract to keep.
   */
  organizationSession(signal: AbortSignal): Promise<unknown> {
    return this.json('/v1/organization/session', signal)
  }

  /**
   * Answer one open request through the Runtime.
   *
   * The version the reader saw travels with the answer so a stale board cannot
   * settle a request that has already moved on.
   * @param attentionId - the request being answered.
   * @param expectedVersion - the version that request's row was read at.
   * @param answer - the person's words.
   * @param signal - request cancellation.
   * @returns the Runtime's reply body.
   */
  answerAttention(
    attentionId: string,
    expectedVersion: number,
    answer: string,
    signal: AbortSignal,
  ): Promise<unknown> {
    return this.json(
      `/v1/organization/attention/${encodeURIComponent(attentionId)}/answer`,
      signal,
      { method: 'POST', body: { expectedVersion, answer } },
    )
  }

  /** One transport for every call: JSON in, JSON out, abortable. */
  private async json(
    path: string,
    signal: AbortSignal,
    options: { readonly method?: string; readonly body?: unknown } = {},
  ): Promise<unknown> {
    const response = await this.transport(`${this.endpoint.baseUrl}${path}`, {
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

  /**
   * One Runtime conversation as a DSH list row.
   *
   * Three facts have to cross over or the row lies about the thread:
   *
   * - The title is a projection value, not a listing field. DSH names rows from
   *   projections, so a summary without one renders "Untitled" beside a Runtime
   *   that has a name for it.
   * - `running` follows the Runtime's own last message state. DSH would
   *   otherwise show a spinner for a settled thread or, worse, a settled dot for
   *   one that is still writing.
   * - An unanswered finished reply is an unread completion. DSH tracks that in
   *   its status service, which reads the journal, so this row carries the
   *   Runtime's own `unread` flag as a projection rather than inventing one.
   */
  private summarize(value: unknown): SessionSummary | undefined {
    if (!isRecord(value)) return undefined
    const row = value as unknown as ConchbaseSummary
    if (typeof row.id !== 'string') return undefined
    const createdAt = typeof row.createdAt === 'string' ? Date.parse(row.createdAt) : NaN
    const messageCount = typeof row.messageCount === 'number' ? row.messageCount : 0
    const lastState = typeof row.lastState === 'string' ? row.lastState : null
    const title = typeof row.title === 'string' && row.title.trim().length > 0 ? row.title.trim() : undefined
    const values = {
      ...(title === undefined ? {} : { title }),
      ...(row.unread === true ? { runtimeUnread: true } : {}),
    }
    return {
      agentAvailable: true,
      sessionId: row.id as never,
      updatedAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
      running: lastState !== null && RUNNING_STATES.has(lastState),
      blank: messageCount === 0,
      ...(this.endpoint.cwd === undefined ? {} : { cwd: this.endpoint.cwd }),
      ...(Object.keys(values).length === 0 ? {} : {
        projections: { kind: 'cached' as const, asOfSeq: messageCount, values },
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
}

/**
 * An assistant message the Runtime is still producing.
 *
 * `turn`/`step` are the coordinates the settlement will use, so the caller can
 * stream into exactly the Step the finished message will occupy.
 */
export interface PendingAssistant {
  readonly messageId: string
  readonly body: string
  readonly turn: number
  readonly step: number
}

/** A conversation's journal, plus the assistant message still being produced. */
interface ConversationPlan {
  readonly events: readonly SessionEventLike[]
  readonly pending: PendingAssistant | undefined
}

type SessionEventLike = {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly surfaceOp?: 'append'
  readonly data: unknown
}

/** States in which the Runtime is still writing an assistant message. */
const LIVE_STATES = new Set(['thinking', 'streaming', 'organizing', 'pending'])

/**
 * Lay one Runtime transcript out as the journal DSH renders.
 *
 * The unit is a Turn: one user message, then the assistant and notice messages
 * that answer it, each assistant message one Step. Sequences are assigned in
 * reading order and stay stable while the prefix of the conversation is
 * unchanged, which is what lets `appendedSince` resume from a cursor.
 *
 * @param conversation - one published conversation.
 * @returns the journal events and the trailing live assistant, if any.
 */
function planConversation(conversation: ConchbaseConversation): ConversationPlan {
  const events: SessionEventLike[] = []
  const sessionId = conversation.id
  const now = Date.now()
  const timeOf = (message: ConchbaseMessage): number => {
    const parsed = Date.parse(message.updatedAt)
    return Number.isFinite(parsed) ? parsed : now
  }
  /*
   * Seq 1 names the transcript. DSH treats `session/title` as a log event that
   * later events may cite, so it precedes the first message and the header is
   * named before anything renders.
   */
  events.push({
    type: 'session/title',
    seq: 1,
    time: now,
    data: { title: conversation.title ?? '', messageSeqs: [], source: { kind: 'fallback' } },
  })

  let turn = 0
  let step = 0
  let turnOpen = false
  let pending: PendingAssistant | undefined

  const closeTurn = (): void => {
    if (!turnOpen) return
    events.push({ type: 'turn/end', seq: 0, time: now, data: { turn, reason: { kind: 'completed' } } })
    turnOpen = false
  }

  for (const message of conversation.messages) {
    const when = timeOf(message)
    const id = `${sessionId}:${message.id}`
    if (message.author === 'user') {
      closeTurn()
      turn += 1
      step = 0
      events.push({ type: 'turn/start', seq: 0, time: when, data: { turn } })
      turnOpen = true
      events.push({
        type: 'user/message',
        seq: 0,
        time: when,
        surfaceOp: 'append',
        data: { id, role: 'user', content: [{ type: 'text', text: message.body }], source: { kind: 'user' } },
      })
      continue
    }
    if (message.author === 'runtime') {
      /*
       * A Runtime notice is the Runtime speaking in its own name: a worker
       * finished, a project closed. It is not a model turn and it must not read
       * as one, so it enters as a user-role `notice` row the transcript
       * collapses. A notice that opens a Turn (a dispatch while the person said
       * nothing) gets its own empty Turn first.
       */
      if (!turnOpen) {
        turn += 1
        step = 0
        events.push({ type: 'turn/start', seq: 0, time: when, data: { turn } })
        turnOpen = true
      }
      events.push({
        type: 'user/message',
        seq: 0,
        time: when,
        surfaceOp: 'append',
        data: {
          id,
          role: 'user',
          content: [{ type: 'text', text: message.body }],
          source: { kind: 'runtime-notice', form: 'notice', summary: summarizeNotice(message.body) },
        },
      })
      continue
    }
    /*
     * An assistant message. One that is still live contributes its Turn and
     * Step but no settlement: the follow loop streams its text into that Step,
     * and the message becomes a durable `assistant/message` when the Runtime
     * finishes. Writing a settlement now would show a truncated answer as final.
     */
    if (!turnOpen) {
      turn += 1
      step = 0
      events.push({ type: 'turn/start', seq: 0, time: when, data: { turn } })
      turnOpen = true
    }
    step += 1
    events.push({ type: 'step/start', seq: 0, time: when, data: { turn, step } })
    if (LIVE_STATES.has(message.state)) {
      pending = { messageId: message.id, body: message.body, turn, step }
      continue
    }
    events.push({
      type: 'assistant/message',
      seq: 0,
      time: when,
      surfaceOp: 'append',
      data: {
        turn,
        step,
        message: {
          id,
          role: 'assistant',
          content: [{ type: 'text', text: message.body }],
          source: { kind: 'model', provider: 'conchbase', model: 'runtime' },
        },
        stream: [],
      },
    })
    events.push({ type: 'step/end', seq: 0, time: when, data: { turn, step } })
  }
  closeTurn()
  return {
    events: events.map((event, index) => ({ ...event, seq: index + 1 })),
    pending,
  }
}

/** One-line form of a Runtime notice for its collapsed row. */
function summarizeNotice(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  return flat.length <= 120 ? flat : `${flat.slice(0, 119).trimEnd()}…`
}
