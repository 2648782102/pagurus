/**
 * Boss board view model.
 *
 * Pure derivation over the Runtime's published organization session. Keeping it
 * away from React lets the rules — which project is running, which worker is
 * waiting on a person, what counts as recent — be tested without a DOM.
 */

export interface OrganizationProject {
  readonly id: string
  readonly state: string
  readonly originTriggerId?: string
}

export interface OrganizationWorker {
  readonly id: string
  readonly projectId?: string
  readonly displayName?: string
  readonly state: string
  /** The provider and model this worker runs on, as the Runtime pinned it. */
  readonly model?: { readonly providerId?: string; readonly modelId?: string }
}

export interface OrganizationReport {
  readonly id: string
  readonly projectId?: string
  readonly workerId?: string
  readonly state: string
  /** The retained body the Runtime published with the record, when it kept one. */
  readonly summary?: string
}

export interface OrganizationAttention {
  readonly id: string
  readonly projectId?: string
  readonly workerId?: string
  readonly state?: string
  readonly questionDigest?: string
  /** The words the worker asked in, when the Runtime retained them. */
  readonly question?: string
  /** Version the Runtime published with this row. */
  readonly expectedVersion?: number
}

export interface OrganizationSession {
  readonly bossSession?: { readonly id: string; readonly state: string; readonly projectIds?: readonly string[] }
  readonly projects?: readonly OrganizationProject[]
  readonly workers?: readonly OrganizationWorker[]
  readonly reports?: readonly OrganizationReport[]
  readonly attentionRequests?: readonly OrganizationAttention[]
}

export interface BossCounts {
  readonly running: number
  readonly projects: number
  readonly attention: number
}

export type BossActivity = 'active' | 'idle' | 'blocked' | 'failed'

export interface BossWorkerRow {
  readonly id: string
  readonly name: string
  readonly state: string
  readonly activity: BossActivity
}

export interface BossProjectRow {
  readonly id: string
  readonly title: string
  readonly state: string
  readonly workers: readonly BossWorkerRow[]
}

export interface BossReportRow {
  readonly id: string
  readonly state: string
  readonly project: string
  readonly worker: string
  readonly body: string
}

export interface BossAttentionRow {
  readonly id: string
  readonly name: string
  readonly project: string
  /** The question itself; empty when the Runtime kept no text. */
  readonly question: string
  /** The version the row was read at, so a stale board cannot settle it. */
  readonly expectedVersion: number
}

export interface BossCommandView {
  readonly counts: BossCounts
  /** Projects with work in flight, or waiting on a person. */
  readonly projects: readonly BossProjectRow[]
  /** How many closed projects the counts include but the list does not draw. */
  readonly closedProjects: number
  readonly attention: readonly BossAttentionRow[]
  readonly reports: readonly BossReportRow[]
}

/** Project states that mean work is still moving. */
const RUNNING_PROJECT_STATES = new Set(['active', 'running', 'resumed'])

/** Worker states that mean the worker itself is doing something now. */
const ACTIVE_WORKER_STATES = new Set(['running', 'active', 'working', 'started'])

/** Worker states that ended badly: the work did not finish. */
const FAILED_WORKER_STATES = new Set(['failed', 'cancelled', 'error'])

/**
 * Worker states that ended deliberately.
 *
 * An archived project offboards its workers; that is a tidy close, not a fault,
 * and painting it red trained the reader to ignore the colour.
 */
const RETIRED_WORKER_STATES = new Set(['offline', 'offboarded', 'revoked', 'retired'])

/** Worker states waiting on a person. */
const BLOCKED_WORKER_STATES = new Set(['waiting', 'blocked', 'attention', 'waiting_attention'])

/** A worker's activity, in the four states a reader can act on. */
export function workerActivity(state: string): BossActivity {
  if (ACTIVE_WORKER_STATES.has(state)) return 'active'
  if (FAILED_WORKER_STATES.has(state)) return 'failed'
  if (BLOCKED_WORKER_STATES.has(state)) return 'blocked'
  if (RETIRED_WORKER_STATES.has(state)) return 'idle'
  return 'idle'
}

/**
 * A project id is an address, not a title.
 *
 * A Runtime-minted id is `project_<hex>` and has no words in it; splitting it
 * into a title only produced forty characters of noise. A readable slug is
 * title-cased, and a hash reads as a short reference instead — the reader can
 * still tell two projects apart without reading a whole digest.
 * @param id - the project's published id.
 * @returns a short label.
 */
export function projectTitle(id: string): string {
  const rest = id.replace(/^project[_-]/i, '')
  if (/^[0-9a-f]{16,}$/i.test(rest)) return `未命名项目 · ${rest.slice(0, 6)}`
  const words = rest.split(/[_-]+/).filter(Boolean)
  if (words.length === 0) return id
  return words.map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ')
}

/** Bound one report body to a readable preview without splitting a surrogate pair. */
export function reportPreview(body: string, limit = 160): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  if (flat.length <= limit) return flat
  return `${flat.slice(0, limit - 1).trimEnd()}…`
}

/** Attention rows still waiting on the person; an answered one is history. */
function openAttention(request: OrganizationAttention): boolean {
  return request.state === undefined || request.state === 'open'
}

/**
 * Build the board's rows from one published session.
 *
 * Empty input yields empty rows rather than placeholders: the panel says "no
 * projects yet" in its own copy, and inventing a row would be a claim the
 * Runtime never made. Archived projects stay out of the running counts but are
 * listed last, because "what did I just close" is a real question.
 */
export function buildBossCommandView(session: OrganizationSession | undefined): BossCommandView {
  if (session === undefined) {
    return { counts: { running: 0, projects: 0, attention: 0 }, projects: [], closedProjects: 0, attention: [], reports: [] }
  }
  const projects = session.projects ?? []
  const workers = session.workers ?? []
  const reports = session.reports ?? []
  const attentionRequests = (session.attentionRequests ?? []).filter(openAttention)
  const projectTitleById = new Map(projects.map(project => [project.id, projectTitle(project.id)]))
  const workerNameById = new Map(workers.map(worker => [worker.id, worker.displayName ?? worker.id]))

  const rows: BossProjectRow[] = projects.map(project => ({
    id: project.id,
    title: projectTitle(project.id),
    state: project.state,
    workers: workers
      .filter(worker => worker.projectId === project.id)
      .map(worker => ({
        id: worker.id,
        name: worker.displayName ?? worker.id,
        state: worker.state,
        activity: workerActivity(worker.state),
      })),
  }))
  /*
   * Only projects with work in flight or a worker waiting on a person are drawn.
   * A deployed Runtime accumulates one archived project per finished task;
   * listing them all buried the two things the board exists to show. The
   * closed count stays in `counts.projects`, and the panel names it in one
   * line, so nothing is hidden — it is summarized.
   */
  const live = rows.filter(row => RUNNING_PROJECT_STATES.has(row.state)
    || row.workers.some(worker => worker.activity === 'active' || worker.activity === 'blocked'))

  return {
    counts: {
      running: rows.filter(row => RUNNING_PROJECT_STATES.has(row.state)).length,
      projects: rows.length,
      attention: attentionRequests.length,
    },
    projects: live,
    closedProjects: rows.length - live.length,
    attention: attentionRequests.map(request => ({
      id: request.id,
      name: request.workerId === undefined ? '员工' : workerNameById.get(request.workerId) ?? request.workerId,
      project: request.projectId === undefined ? '' : projectTitleById.get(request.projectId) ?? request.projectId,
      question: reportPreview(request.question ?? '', 240),
      expectedVersion: request.expectedVersion ?? 1,
    })),
    reports: reports.slice(-6).reverse().map(report => ({
      id: report.id,
      state: report.state,
      project: report.projectId === undefined ? '' : projectTitleById.get(report.projectId) ?? report.projectId,
      worker: report.workerId === undefined ? '' : workerNameById.get(report.workerId) ?? report.workerId,
      body: reportPreview(report.summary ?? ''),
    })),
  }
}

/** Whether any worker anywhere is currently active, for the board's live dot. */
export function hasActiveWork(view: BossCommandView): boolean {
  return view.projects.some(project => project.workers.some(worker => worker.activity === 'active'))
}

/** Running workers, for the counts strip. */
export function runningWorkerCount(view: BossCommandView): number {
  return view.projects.reduce(
    (total, project) => total + project.workers.filter(worker => worker.activity === 'active').length,
    0,
  )
}

/**
 * A project as the project page lists it.
 *
 * The project page is the full record — every project, not only the ones with
 * work in flight — because its job is to find one, not to report an alarm. The
 * board's narrower rule stays in `buildBossCommandView`.
 */
export interface BossProjectDetail {
  readonly id: string
  readonly title: string
  readonly state: string
  readonly running: boolean
  readonly workers: readonly BossWorkerRow[]
  readonly reports: number
}

/**
 * Build the project page's rows.
 * @param session - one published organization document.
 * @returns every project, live first, then the archive; ties keep the Runtime's order.
 */
export function buildProjectRows(session: OrganizationSession | undefined): readonly BossProjectDetail[] {
  if (session === undefined) return []
  const projects = session.projects ?? []
  const workers = session.workers ?? []
  const reports = session.reports ?? []
  const rows = projects.map((project): BossProjectDetail => {
    const own = workers.filter(worker => worker.projectId === project.id)
    return {
      id: project.id,
      title: projectTitle(project.id),
      state: project.state,
      running: RUNNING_PROJECT_STATES.has(project.state),
      workers: own.map(worker => ({
        id: worker.id,
        name: worker.displayName ?? worker.id,
        state: worker.state,
        activity: workerActivity(worker.state),
      })),
      reports: reports.filter(report => report.projectId === project.id).length,
    }
  })
  return [...rows.filter(row => row.running), ...rows.filter(row => !row.running)]
}

/** One staff member as the staff page lists them. */
export interface BossStaffRow {
  readonly id: string
  readonly name: string
  readonly state: string
  readonly activity: BossActivity
  readonly project: string
  readonly model: string
}

/**
 * Build the staff page's rows.
 *
 * A worker's own record carries the model it runs on; the page shows it because
 * "who is working" is not useful without "on what". Staff are ordered by what a
 * reader can act on — waiting on a person first, then working, then idle, then
 * stopped — because the roster only grows.
 * @param session - one published organization document.
 * @returns every worker, most actionable first.
 */
export function buildStaffRows(session: OrganizationSession | undefined): readonly BossStaffRow[] {
  if (session === undefined) return []
  const projects = session.projects ?? []
  const projectTitleById = new Map(projects.map(project => [project.id, projectTitle(project.id)]))
  const rank: Record<BossActivity, number> = { blocked: 0, active: 1, idle: 2, failed: 3 }
  return (session.workers ?? [])
    .map((worker): BossStaffRow => {
      const activity = workerActivity(worker.state)
      return {
        id: worker.id,
        name: worker.displayName ?? worker.id,
        state: worker.state,
        activity,
        project: worker.projectId === undefined ? '' : projectTitleById.get(worker.projectId) ?? worker.projectId,
        model: worker.model?.modelId ?? '',
      }
    })
    .sort((left, right) => rank[left.activity] - rank[right.activity])
}

/** One report as the inbox lists it. */
export interface BossReportDetail {
  readonly id: string
  readonly state: string
  readonly project: string
  readonly worker: string
  readonly body: string
  readonly hasBody: boolean
}

/**
 * Build the report inbox, newest first.
 *
 * A report with no retained body says so in its own row; the inbox never
 * substitutes a digest for the sentence a worker wrote.
 * @param session - one published organization document.
 * @returns every report the Runtime retained, newest first.
 */
export function buildReportRows(session: OrganizationSession | undefined): readonly BossReportDetail[] {
  if (session === undefined) return []
  const projects = session.projects ?? []
  const workers = session.workers ?? []
  const projectTitleById = new Map(projects.map(project => [project.id, projectTitle(project.id)]))
  const workerNameById = new Map(workers.map(worker => [worker.id, worker.displayName ?? worker.id]))
  return [...(session.reports ?? [])].reverse().map((report): BossReportDetail => {
    const summary = report.summary ?? ''
    return {
      id: report.id,
      state: report.state,
      project: report.projectId === undefined ? '' : projectTitleById.get(report.projectId) ?? report.projectId,
      worker: report.workerId === undefined ? '' : workerNameById.get(report.workerId) ?? report.workerId,
      body: summary,
      hasBody: summary.trim().length > 0,
    }
  })
}
