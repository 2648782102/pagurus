/** Session Remote owner: cold reads, explicit Agent commands, and live control state. */

import { hostname } from 'node:os'
import { resolve } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { errorChain, type ReasoningEffortId, type MessageSource } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-client-file-upload'
import { canOpenNativePath, nativeFileManager, nativeFileApplications, openNativeFileApplication, openNativeAssociatedPath, revealNativePath } from '@deepseek-ai/dsh-native-command'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection-cache'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import { Remote, RemoteError, TypertRemoteService, principalOf } from '@deepseek-ai/dsh-typert-protocol'
import { canonicalClientTimeZone } from '@deepseek-ai/dsh-util-time'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-api-remote-access'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  ApiSessionAgentController,
  type ApiSessionAgentResult,
} from './agent.ts'
import { SessionCommandController, hasPromptContent } from './commands.ts'
import { resolveSessionResource } from './session-resource.ts'
import { SessionControlController } from './control.ts'
import { HistoryController } from './history/controller.ts'
import { StateController } from './state/controller.ts'
import { WebController } from './web/controller.ts'
import { SessionFileReferences } from './file-references.ts'
import { ApiSessionList } from './list.ts'
import { buildModelCatalog, hasProviderApiKey } from './catalog.ts'
import { SessionSkillCatalog } from './skill-catalog.ts'
import { SessionMediaReferences } from './media-references.ts'
import { BOSS_ANSWER_PATH, BOSS_COMMAND_PATH, ConchbaseSessionSource } from './conchbase-client.ts'
import { ConchbaseLiveTail } from './conchbase-live.ts'
import { ArchivedSessionGate } from './archived-session-gate.ts'
import type {
  ModelCatalog,
  SessionWorkspacePathApplication,
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionControlFrame,
  SessionCreateRequest,
  SessionCreateValue,
  SessionFollowFrame,
  SessionFollowRequest,
  SessionForkRequest,
  SessionForkValue,
  SessionListRequest,
  SessionListValue,
  SessionOpenWorkspacePathRequest,
  SessionOpenWorkspacePathValue,
  SessionEventsPage, SessionPageRequest, SessionEventFrame, SessionObserveEventRequest,
  SessionProjectionFrame, SessionStateRequest, SessionState, SessionWaitRequest, SessionWaitValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionSearchRequest,
  SessionSearchValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionProjectionsRequest,
  SessionProjectionsValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
} from './types.ts'

export type * from './types.ts'
export { ApiSessionNotFound } from './agent.ts'
export { SessionFileReferences } from './file-references.ts'
export { SessionSkillCatalog } from './skill-catalog.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host Session business API and Remote namespace owner. */
    sessionController: SessionController
  }
}

/** Session Controller deployment policy. */
export interface Config {
  /** Override platform desktop-opener detection. */
  readonly nativeOpen?: boolean
  /** Positive integral milliseconds of list work before yielding between complete rows. */
  readonly listWorkSliceMs?: number
  /**
   * Runtime this deployment reads Sessions from, e.g. `http://127.0.0.1:4318`.
   *
   * When set, the four Session reads that define a conversation — list, page,
   * create, prompt — are served by that Runtime instead of the harness's own
   * store and Agent loop. Everything the UI consumes keeps its published shape.
   */
  readonly conchbaseUrl?: string
  /**
   * Workspace directory the Runtime reports, used to group its conversations
   * under the matching DSH workspace.
   */
  readonly conchbaseCwd?: string
}

/** Deployment policy after schema defaults have been applied. */
type ResolvedConfig = Config & { readonly listWorkSliceMs: number }

/** Host integrations replaceable by direct unit tests. */
export interface SessionControllerInternals {
  /** Native default-application handoff. */
  readonly openPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Native file-association query. */
  readonly fileApplications?: typeof nativeFileApplications
  /** Explicit registered-application handoff. */
  readonly openFileApplication?: typeof openNativeFileApplication
  /** Native file-manager handoff. */
  readonly revealPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Native handoff availability probe. */
  readonly canOpenPath?: () => boolean
}

/** Host service backing the generated `ctx.remote.session` namespace. */
export class SessionController extends TypertRemoteService {
  static inject = [
    'agentDefaultModel',
    'agents',
    'attachments',
    'fileUploads',
    'fs',
    'llm',
    'remoteAccess',
    'sessions',
    'sessionProjections',
    'sessionQuery',
    'typert',
    'typertGateway',
    'workspaceRegistry',
  ]

  static Config: z<Config, ResolvedConfig> = z.object({
    nativeOpen: z.boolean(),
    listWorkSliceMs: z.natural().min(1).default(16),
    conchbaseUrl: z.string(),
    conchbaseCwd: z.string(),
  })

  private historyController!: HistoryController
  private stateController!: StateController
  private webController!: WebController

  private agents!: ApiSessionAgentController
  private commands!: SessionCommandController
  private controlState!: SessionControlController
  private listState!: ApiSessionList
  /** Runtime-backed Session source; absent when this deployment owns its own store. */
  private conchbase: ConchbaseSessionSource | undefined
  /** Workspace directory the Runtime reports, registered so its sessions group. */
  private readonly runtimeCwd: string | undefined
  private readonly openPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly fileApplications: typeof nativeFileApplications
  private readonly openFileApplication: typeof openNativeFileApplication
  private readonly revealPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly canOpenPath: () => boolean
  private readonly listWorkSliceMs: number
  private readonly promotions = new Set<Promise<void>>()

  /**
   * @param ctx - Host context containing the Session capability assembly.
   * @param config - native-opener and list-scheduling deployment policy.
   * @param internals - host integrations replaceable by direct unit tests.
   */
  constructor(ctx: Context, config: Config, internals: SessionControllerInternals = {}) {
    super(ctx, 'sessionController', { namespace: 'session' })
    this.listWorkSliceMs = SessionController.Config(config).listWorkSliceMs
    this.fileApplications = internals.fileApplications ?? nativeFileApplications
    this.openFileApplication = internals.openFileApplication ?? openNativeFileApplication
    this.openPath = internals.openPath ?? openNativeAssociatedPath
    this.revealPath = internals.revealPath ?? revealNativePath
    this.canOpenPath = internals.canOpenPath
      ?? (() => config.nativeOpen ?? (internals.openPath !== undefined || canOpenNativePath()))
    /*
     * Constructed once from config so a bad URL fails at startup rather than on
     * the first click, and so no request path re-reads configuration.
     */
    this.conchbase = config.conchbaseUrl === undefined
      ? undefined
      : new ConchbaseSessionSource({
        baseUrl: config.conchbaseUrl,
        ...(config.conchbaseCwd === undefined ? {} : { cwd: config.conchbaseCwd }),
      })
    this.runtimeCwd = config.conchbaseCwd
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    /*
     * Register the Runtime's directory as a Workspace.
     *
     * The browser groups sessions by the `cwd` they report, and a directory
     * that is not a registered Workspace has no group to land in — the sessions
     * then appear under "Ungrouped" instead of beside the workspace the person
     * is actually working in. The Runtime's own root is that workspace.
     */
    const runtimeCwd = this.conchbase === undefined ? undefined : this.runtimeCwd
    if (runtimeCwd !== undefined) {
      try {
        await ctx.workspaceRegistry.create(runtimeCwd)
      } catch (error) {
        // Already registered is the common case on a restart; anything else is
        // reported without blocking Session reads, which do not need a group.
        process.stderr.write(`[conchbase] workspace ${runtimeCwd}: ${error instanceof Error ? error.message : String(error)}\n`)
      }
    }
    /*
     * The Boss board reads the Runtime's organization projection. The page is
     * served from this Host, and the Runtime binds loopback on another port, so
     * a browser fetch would be cross-origin. The Host answers the one GET under
     * its own origin through the same admitted peer, which also keeps the
     * Runtime's port out of the page.
     */
    if (this.conchbase === undefined) {
      // A harness-owned deployment has no organization projection to publish.
    } else {
      const runtime = this.conchbase
      ctx.inject(['webServer'], (webCtx) => {
        webCtx.effect(() => webCtx.webServer.register({
          kind: 'exact', path: BOSS_COMMAND_PATH, auth: 'required',
          handler: async (request, response) => {
            if (request.method !== 'GET') {
              response.statusCode = 405
              response.setHeader('allow', 'GET')
              response.end()
              return
            }
            try {
              const body = await runtime.organizationSession(AbortSignal.timeout(10_000))
              response.statusCode = 200
              response.setHeader('content-type', 'application/json; charset=utf-8')
              response.setHeader('cache-control', 'no-store')
              response.end(JSON.stringify(body))
            } catch (error) {
              response.statusCode = 502
              response.setHeader('content-type', 'application/json; charset=utf-8')
              response.end(JSON.stringify({ error: error instanceof Error ? error.message.slice(0, 200) : 'organization read failed' }))
            }
          },
        }), `session-controller: GET ${BOSS_COMMAND_PATH}`)
        /*
         * One request's decision, under the same origin. The reader's answer is
         * the only thing that can unblock the worker, so this route carries it
         * rather than asking the page to compose a Runtime URL.
         */
        webCtx.effect(() => webCtx.webServer.register({
          kind: 'prefix', path: BOSS_ANSWER_PATH, auth: 'required',
          handler: async (request, response) => {
            if (request.method !== 'POST') {
              response.statusCode = 405
              response.setHeader('allow', 'POST')
              response.end()
              return
            }
            const suffix = (request.url ?? '').slice(BOSS_ANSWER_PATH.length)
            const match = /^\/([A-Za-z0-9_-]{1,200})\/answer$/.exec(suffix)
            if (match?.[1] === undefined) {
              response.statusCode = 404
              response.end()
              return
            }
            let body: unknown
            try {
              const chunks: Buffer[] = []
              for await (const chunk of request) chunks.push(chunk as Buffer)
              body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
            } catch {
              response.statusCode = 400
              response.setHeader('content-type', 'application/json; charset=utf-8')
              response.end(JSON.stringify({ error: 'answer must be JSON' }))
              return
            }
            const record = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
            const expectedVersion = record['expectedVersion']
            const answer = record['answer']
            if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion)
              || typeof answer !== 'string') {
              response.statusCode = 400
              response.setHeader('content-type', 'application/json; charset=utf-8')
              response.end(JSON.stringify({ error: 'answer needs an integer expectedVersion and a string answer' }))
              return
            }
            try {
              const result = await runtime.answerAttention(
                match[1], expectedVersion, answer.slice(0, 600), AbortSignal.timeout(20_000),
              )
              response.statusCode = 200
              response.setHeader('content-type', 'application/json; charset=utf-8')
              response.setHeader('cache-control', 'no-store')
              response.end(JSON.stringify(result))
            } catch (error) {
              response.statusCode = 502
              response.setHeader('content-type', 'application/json; charset=utf-8')
              response.end(JSON.stringify({ error: error instanceof Error ? error.message.slice(0, 200) : 'answer failed' }))
            }
          },
        }), `session-controller: POST ${BOSS_ANSWER_PATH}/<id>/answer`)
      })
    }
    ctx.typert.resources.register('session', { resolve: resolveSessionResource })
    this.agents = new ApiSessionAgentController(ctx)
    this.agents.initialize()
    this.commands = new SessionCommandController(ctx, this.agents, process.cwd())
    ctx.effect(() => ctx.fileUploads.registerAgentResolver(async (sessionId) => {
      const result = await this.agents.resolveAgent(sessionId)
      if ('error' in result) throw result.error
      return result.agent
    }), 'session-controller: file-upload Agent resolver')
    this.controlState = new SessionControlController(ctx)
    // Registered before history so reverse-order teardown closes every
    // follower before waiting for already-admitted promotions.
    ctx.effect(() => async () => {
      await Promise.allSettled([...this.promotions])
    }, 'session-controller.promotions')
    // Assistant-stream observation must be live before the list read yields: an Agent's
    // opening frame arriving during that await would otherwise have no listener.
    this.historyController = new HistoryController(ctx)
    this.stateController = new StateController(ctx, this.historyController)
    this.webController = new WebController(ctx, this.historyController, (observation) => { this.promote(observation) })
    /*
     * The sidebar reads summaries through the list projection, not through the
     * Remote `list` method, so the Runtime has to be wired in here as well —
     * otherwise the UI shows an empty library while `page` already serves a
     * full transcript.
     */
    const runtimeSource = this.conchbase
    this.listState = new ApiSessionList(
      ctx,
      this.listWorkSliceMs,
      runtimeSource === undefined
        ? undefined
        : async signal => (await runtimeSource.list(signal)).items,
    )
    await this.commands.initialize()
    ctx.fiber.assertActive()
    await this.listState.initialize()
    ctx.fiber.assertActive()
    ctx.plugin(SessionFileReferences)
    ctx.plugin(SessionMediaReferences)
    ctx.plugin(SessionSkillCatalog)
    // An archived Session, or a subagent descendant of one, runs no model step
    // until it is restored; what it still runs is stopped by the owners that
    // answer the Workspace registry's archive-admission events.
    ctx.plugin(ArchivedSessionGate)

    ctx.on('session/created', (session) => {
      ctx.emit('api-session/added', this.listState.summaryFor(session))
    })
    ctx.on('session/disposed', (session) => {
      ctx.emit('api-session/removed', session.id)
    })
    const publishAgentAvailability = ({ agent }: { agent: Agent }): undefined => {
      if (ctx.sessions.get(agent.id) === agent.session) {
        ctx.emit('api-session/added', this.listState.summaryFor(agent.session))
      }
    }
    ctx.on('agent/created', publishAgentAvailability)
    ctx.on('agent/disposed', publishAgentAvailability)
    ctx.on('agent/status', ({ agent, status }) => {
      ctx.emit('api-session/status', agent.id, status === 'running')
    })
    ctx.on('agent/error', ({ agent, error }) => {
      ctx.emit('api-session/error', agent.id, errorChain(error))
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'user') return
      ctx.emit('api-session/activity', session.id, event.time)
    })
  }

  /**
   * Request background activation through the existing Session Agent controller.
   * @param observation - owned lease disposed by the background task; callers retain their own lease separately.
   */
  private promote(observation: SessionObservation): void {
    const sessionId = observation.header.id
    const task = (async () => {
      using ownedObservation = observation
      const result = await this.agents.resolveObservedAgent(ownedObservation)
      if ('error' in result) this.ctx.emit('api-session/error', sessionId, result.error.message)
    })().catch((error: unknown) => {
      this.ctx.logger.error(`session-controller: background activation for "${sessionId}" failed: ${errorChain(error)}`)
    })
    this.promotions.add(task)
    void task.finally(() => { this.promotions.delete(task) })
  }

  /**
   * Resolve or resume one ordinary Session for another Host API domain.
   * @param sessionId - Session identity whose Agent owns the operation.
   * @returns the live Agent or the stable Session-domain failure.
   */
  resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    return this.agents.resolveAgent(sessionId)
  }

  /**
   * Read all visible Session rows without resuming an Agent.
   * @param _request - reserved empty list request.
   * @param signal - cancellation for persistence reads and summary generation.
   * @returns visible Session summaries ordered by activity.
   */
  @Remote('list')
  async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue> {
    if (this.conchbase !== undefined) return this.conchbase.list(signal)
    const items = await this.listState.list(signal)
    return { items: items.filter(item => this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })) }
  }

  /**
   * Search visible Session content without resuming an Agent. A non-owner
   * receives only the hits whose Session `allows()` admits; `hasMore`
   * describes the bounded result before that filtering.
   * @param request - literal message-content query.
   * @param signal - cancellation for list and search reads.
   * @returns authorized bounded Session search results.
   */
  @Remote('search')
  async search(request: SessionSearchRequest, signal: AbortSignal): Promise<SessionSearchValue> {
    const result = await this.listState.search(request.query, signal)
    return { ...result, items: result.items.filter(item => this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId })) }
  }

  /**
   * Create one ordinary Session for a new conversation, reusing the named blank Session while it is reusable.
   * @param request - optional blank Session to reuse, location, and Agent preset.
   * @returns the created or reused Session identity and its preset when configured.
   */
  @Remote('create')
  create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    if (this.conchbase !== undefined) {
      return this.conchbase.create(request, AbortSignal.timeout(30_000))
    }
    return this.commands.create(request)
  }

  /**
   * Select one Session-local model after explicitly resuming the Session; save the default in the background.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection installed for the Session, without waiting for default persistence.
   */
  @Remote('selectModel')
  selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    return this.commands.selectModel(request)
  }

  /**
   * Select the first available account model after login when no provider API key is configured.
   * @returns after saving the first available model or retaining the existing default.
   */
  @Remote
  async initializeDefaultModel(): Promise<void> {
    const provider = 'deepseek-account'
    if (await hasProviderApiKey(this.ctx)) return
    const catalog = await buildModelCatalog(this.ctx)
    const model = catalog.groups.find(group => group.id === provider)?.models[0]
    if (model === undefined) throw new RemoteError('session/provider-models-unavailable',
      `provider "${provider}" has no available models`, { provider })
    const selection = { provider, model: model.id,
      ...model.reasoning?.defaultEffort === undefined ? {}
        : { reasoningEffort: brandString<ReasoningEffortId>(model.reasoning.defaultEffort) },
    }
    await this.ctx.agentDefaultModel.saveSelection(selection)
  }

  /**
   * Describe every currently routable model for Host-generation selectors.
   * @returns provider-grouped models, the deployment default, and isolated provider failures.
   */
  @Remote('modelCatalog')
  modelCatalog(): Promise<ModelCatalog> {
    /*
     * The composer's model chip is gated on this read; answering it from the
     * Runtime is what moves it off "Loading models…".
     */
    if (this.conchbase !== undefined) {
      return this.conchbase.modelCatalog(AbortSignal.timeout(15_000)) as Promise<ModelCatalog>
    }
    return buildModelCatalog(this.ctx)
  }

  /**
   * Report whether this deployment can hand a Session workspace path to a native desktop.
   * @returns true when the matching open operation is available.
   */
  @Remote
  canOpenWorkspacePath(): boolean {
    return this.canOpenPath()
  }

  /**
   * Describe the serving desktop for authenticated file-action routes.
   * @returns Host name, configured availability, and platform-specific file-manager behavior.
   */
  workspaceDesktop(): { name: string; available: boolean; fileManager: 'finder' | 'explorer' | 'directory' | null } {
    const fileManager = nativeFileManager()
    return { name: hostname(), available: fileManager !== null && this.canOpenPath(), fileManager }
  }

  /**
   * Verify one path through the composed filesystem and open it on the Host desktop.
   * @param request - path after best-effort Session workspace resolution.
   * @param signal - caller lifetime; abort terminates the native command.
   * @returns confirmation after the native opener accepts the path.
   * @throws RemoteError when the request is invalid, has no verified Host mapping, is cancelled, or the opener fails.
   */
  @Remote('openWorkspacePath')
  async openWorkspacePath(
    request: SessionOpenWorkspacePathRequest,
    signal: AbortSignal,
  ): Promise<SessionOpenWorkspacePathValue> {
    try {
      const path = await this.verifyDesktopPath(request.path, signal)
      if (request.action === 'reveal') await this.revealPath(path, signal)
      else if (request.application !== undefined) await this.openFileApplication(path, request.application, signal)
      else await this.openPath(path, signal)
      return { opened: true }
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'path open was aborted', {})
      if (error instanceof RemoteError) throw error
      throw new RemoteError(
        'gateway/internal',
        'path open failed',
        {},
        { cause: error },
      )
    }
  }

  /**
   * Query current file handlers on the serving desktop without activating an Agent.
   * @param request - file path in Host filesystem syntax.
   * @param signal - caller lifetime, propagated to filesystem and desktop queries.
   * @returns OS application names, icons, and default selection; empty when desktop opening is unavailable.
   * @throws RemoteError when the path is invalid, the query is cancelled, or native discovery fails.
   */
  @Remote('workspacePathApplications')
  async workspacePathApplications(
    request: { readonly path: string }, signal: AbortSignal,
  ): Promise<readonly SessionWorkspacePathApplication[]> {
    if (!this.canOpenPath()) return []
    try {
      const path = await this.verifyDesktopPath(request.path, signal)
      return await this.fileApplications(path, signal)
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'application query was aborted', {})
      if (error instanceof RemoteError) throw error
      throw new RemoteError('gateway/internal', 'file application query failed', {}, { cause: error })
    }
  }

  private async verifyDesktopPath(path: string, signal: AbortSignal): Promise<string> {
    if (path.length === 0) throw new RemoteError('gateway/bad-request', 'A non-empty file path is required', {})
    signal.throwIfAborted()
    const hostPath = resolve(path)
    const { fs } = this.ctx
    const mapped = fs.processPathFromHostPath(hostPath)
    if (mapped === undefined || fs.processPath(await fs.resolve(mapped, { signal })) !== hostPath) {
      throw new RemoteError('gateway/bad-request', 'Path has no verified Host path', {})
    }
    signal.throwIfAborted()
    return hostPath
  }

  /**
   * Rename one Session after explicitly resuming it.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  @Remote('rename')
  rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    return this.commands.rename(request)
  }

  /**
   * Fork one cold-readable exact event prefix into a new Session. An omitted
   * boundary selects the latest completed-turn prefix; an open cut receives
   * synthetic fork closers.
   * @param request - source Session, optional exact inclusive event boundary, and migration preflight choice.
   * @returns the new Session identity.
   */
  @Remote('fork')
  async fork(request: SessionForkRequest): Promise<SessionForkValue> {
    if (request.allowMigration === false && this.ctx.sessions.get(request.sessionId) === undefined) {
      const stored = await this.ctx.get('sessionPersistence')?.stat(request.sessionId)
      if (stored?.formatStatus === 'migration-required' && this.ctx.sessions.get(request.sessionId) === undefined) {
        throw new RemoteError('session/migration-required', 'Open the source Session to complete migration before forking', {
          sessionId: request.sessionId,
        })
      }
    }
    return this.commands.fork(request)
  }

  /**
   * Admit one prompt after explicitly resuming its Session.
   * @param request - Session identity, prompt content, source metadata, and delivery mode.
   * @param signal - caller cancellation before prompt admission begins.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  @Remote('prompt')
  async prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue> {
    signal.throwIfAborted()
    if (request.content.length > 0 && !hasPromptContent(request.content)) {
      throw new RemoteError('gateway/bad-request', 'prompt content must include non-whitespace text or an attachment', {})
    }
    /*
     * A Runtime deployment owns the Agent loop, so the prompt is forwarded as
     * text and its reply arrives through the same conversation `page` reads.
     * Attachments are not translated here: forwarding only the text is honest,
     * while dropping a binary silently is not, so a message carrying one is
     * refused below instead of being half-sent.
     */
    if (this.conchbase !== undefined) {
      const text = request.content
        .filter((part): part is { readonly type: 'text'; readonly text: string } => part.type === 'text')
        .map(part => part.text)
        .join('\n')
      if (request.content.some(part => part.type !== 'text')) {
        throw new RemoteError(
          'gateway/bad-request',
          'this deployment forwards text prompts to its Runtime; attachments travel with the Runtime client instead',
          {},
        )
      }
      await this.conchbase.prompt(request.sessionId, text, signal)
      return { accepted: true }
    }
    const clientTimeZone = request.clientTimeZone === undefined
      ? undefined
      : canonicalClientTimeZone(request.clientTimeZone)
    if (request.clientTimeZone !== undefined && clientTimeZone === undefined) {
      throw new RemoteError(
        'session/invalid-time-zone',
        'clientTimeZone must be UTC or a valid IANA Area/Location name',
        { value: request.clientTimeZone },
      )
    }
    // The caller is recorded only when it is not the owner, so owner messages keep their exact source.
    const principal = principalOf(this.ctx.invocation)
    const source: MessageSource = {
      kind: request.content.length === 0 ? 'retry' : 'user',
      rpcId: request.requestId,
      ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
      ...(principal === undefined ? {} : { principal }),
    }
    return this.commands.prompt(request, source)
  }

  /**
   * Read one image from the attachment store after gateway authorization.
   * @param request - image reference and gateway permission scope; Session existence is not checked.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  @Remote('attachment')
  attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    return this.commands.attachment(request)
  }

  /**
   * Mutate one still-pending queue occurrence, resuming a cold Agent first.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  @Remote('updateQueue')
  updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    return this.commands.updateQueue(request)
  }

  /**
   * Cancel one active Agent turn without dropping its pending inbox.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  @Remote('cancel')
  cancel(request: SessionCancelRequest): SessionCancelValue {
    return this.commands.cancel(request)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @deprecated Use `events`; this entry point remains for existing Web callers.
   * @param request - durable address, optional fixed cut, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page with its inclusive cursor; an omitted `throughSeq` selects the observed log end.
   */
  @Remote('page')
  page(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    /*
     * A Runtime conversation has no subagent tree, so only a plain session
     * address can be served; a subagent address keeps the harness path rather
     * than silently reading the parent conversation.
     */
    if (this.conchbase !== undefined && request.address.kind === 'session') {
      return this.conchbase.page(request.address.sessionId, signal)
    }
    return this.historyController.events(request, signal)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @param request - durable address, optional fixed cut, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page with its inclusive cursor.
   */
  @Remote
  events(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage> {
    return this.historyController.events(request, signal)
  }

  /**
   * Subscribe to Session events without reading a snapshot.
   * @param request - Session address.
   * @param signal - subscription cancellation.
   * @returns readiness and subsequent events, without a snapshot.
   */
  @Remote({ mode: 'stream' })
  observeEvent(request: SessionObserveEventRequest, signal: AbortSignal): AsyncIterable<SessionEventFrame> {
    return this.historyController.observeEvent(request, signal)
  }

  /**
   * Subscribe to Session projection changes.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns readiness followed by one projection change frame per committed event.
   */
  @Remote({ mode: 'stream' })
  observeProjections(request: SessionProjectionsRequest, signal: AbortSignal): AsyncIterable<SessionProjectionFrame> {
    return this.historyController.observeProjections(request, signal)
  }

  /**
   * Read passive Session state.
   * @param request - target Session.
   * @param signal - read cancellation.
   * @returns current passive state.
   */
  @Remote
  state(request: SessionStateRequest, signal: AbortSignal): Promise<SessionState> {
    return this.stateController.state(request, signal)
  }

  /**
   * Subscribe to complete Session state replacements.
   * @param request - target Session.
   * @param signal - subscription cancellation.
   * @returns complete passive state replacements.
   */
  @Remote({ mode: 'stream' })
  observeState(request: SessionStateRequest, signal: AbortSignal): AsyncIterable<SessionState> {
    return this.stateController.observeState(request, signal)
  }

  /**
   * Wait for Session quiescence or pending input with bounded assistant output.
   * @param request - Session, wait bounds and output window.
   * @param signal - caller cancellation.
   * @returns stopping state and bounded assistant output.
   */
  @Remote
  wait(request: SessionWaitRequest, signal: AbortSignal): Promise<SessionWaitValue> {
    return this.stateController.wait(request, signal)
  }

  /**
   * Follow one Session log from its opening or resume cursor.
   * @param request - durable address and last committed sequence already held by the caller.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns a complete opening snapshot followed by gap-free durable event
   *   frames and optional cursorless assistant-stream frames.
   */
  @Remote({ mode: 'stream' })
  follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame> {
    /*
     * A Runtime conversation publishes one complete opening snapshot, then
     * tails its own transcript.
     *
     * DSH's journal contract is "snapshot, then gap-free appends". The Runtime
     * has no journal to subscribe to, so the tail is a bounded poll: each new
     * message becomes an append frame keyed by its sequence, which is the same
     * monotonic ordering the adapter already validates. Ending the stream after
     * the snapshot — the previous behaviour — left the column rendered but dead:
     * a reply produced after opening never appeared.
     */
    if (this.conchbase !== undefined && request.address.kind === 'session') {
      const source = this.conchbase
      const sessionId = request.address.sessionId
      return (async function* live() {
        const snapshot = await source.follow(sessionId, signal)
        yield { ...snapshot } as unknown as SessionFollowFrame
        let cursor = snapshot.cursor
        /*
         * Live presentation state.
         *
         * A Runtime message is one growing body, so "streaming" is the diff of
         * two reads: each poll publishes only the newly appended suffix, into
         * the Step coordinates the settlement will occupy. Every assistant
         * frame carries the next revision — the journal adapter validates a
         * dense sequence starting at the opening baseline — and one attempt id
         * spans the whole message, so the client folds its chunks into one row.
         *
         * Settlement order matters. The durable `assistant/message` is emitted
         * first, which stages it against the open attempt; the terminal frame
         * then names it as committed, which publishes the message and retires
         * the transient prefix in a single commit. Ending as "abandoned" before
         * the settlement arrived would blink the row away and back.
         */
        const tail = new ConchbaseLiveTail(snapshot.cursor)
        /*
         * The loop condition narrows `signal.aborted` to false, so a direct
         * re-read after the sleep is statically "unnecessary". Cancellation
         * during the sleep is exactly the case that matters, so it is read
         * through a call the checker cannot narrow.
         */
        const cancelled = (): boolean => signal.aborted
        const pendingNow = async () => {
          try {
            return await source.pendingAssistant(sessionId, signal)
          } catch {
            // A transient read failure is not a failed turn: the next poll tries
            // again, and the durable settlement publishes regardless.
            return undefined
          }
        }
        if (snapshot.pending !== undefined) {
          for (const frame of tail.accept(snapshot.pending, Date.now())) {
            yield { type: 'assistant-stream', frame }
          }
        }
        while (!signal.aborted) {
          // 400ms: a Runtime reply is produced in seconds, and this is the
          // cadence at which its growth reads as typing rather than as pastes.
          await new Promise(resolve => setTimeout(resolve, 400))
          if (cancelled()) return
          const appended = await source.appendedSince(sessionId, cursor, signal)
          for (const entry of appended) {
            yield entry as SessionFollowFrame
            const event = (entry as unknown as { event: { seq: number; type?: string } }).event
            cursor = Math.max(cursor, event.seq)
            if (event.type === 'assistant/message') {
              const terminal = tail.settle(event.seq, 'assistant/message')
              if (terminal !== undefined) yield { type: 'assistant-stream', frame: terminal }
            }
          }
          /*
           * One live read per poll serves both cases. After a settlement the
           * next reply's opening appears here; while an attempt is open the
           * same read yields its suffix. `accept` decides from the message id.
           */
          const pending = await pendingNow()
          if (pending !== undefined) {
            for (const frame of tail.accept(pending, Date.now())) {
              yield { type: 'assistant-stream', frame }
            }
          }
        }
      })()
    }
    return this.webController.follow(request, signal)
  }

  /**
   * Read exact projections, returning cached hints only when migration is required.
   * @param request - Session whose current values are required.
   * @param signal - cancellation for the Session read.
   * @returns a sequenced baseline, cached hints when migration is deferred, or null when absent.
   */
  @Remote('projections')
  projections(request: SessionProjectionsRequest, signal: AbortSignal): Promise<SessionProjectionsValue> {
    if (this.conchbase !== undefined) {
      return this.conchbase.projections(request.sessionId, signal)
    }
    return this.historyController.projections(request, signal)
  }

  /**
   * Stream a complete live-control baseline followed by replacement frames.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns one complete baseline followed by live replacement frames.
   */
  @Remote({ mode: 'stream' })
  async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    for await (const frame of this.controlState.control(signal)) {
      switch (frame.type) {
        case 'baseline': {
          const projections = Object.fromEntries(Object.entries(frame.value.projections)
            .filter(([sessionId]) => this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId as SessionId })))
          yield { type: 'baseline', value: { ...frame.value, projections } }
          break
        }
        case 'projection':
          if (this.ctx.remoteAccess.allows({ kind: 'session', id: frame.sessionId })) yield frame
          break
        /* v8 ignore next -- closed control-frame union. */
        default:
          assertNever(frame)
      }
    }
  }
}

export default SessionController
