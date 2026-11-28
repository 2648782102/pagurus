/**
 * The organization, as three full centre panels.
 *
 * The board beside the conversation answers "what is happening now" in a narrow
 * column. These are the pages a reader opens when they came to look something
 * up: every project including the archive, the whole roster, and every report
 * the Runtime kept. All three read one shared document, so they agree with each
 * other and with the board.
 */
import type { ReactNode } from 'react'
import {
  buildProjectRows, buildReportRows, buildStaffRows,
  type BossActivity,
} from './model.ts'
import { useOrganization } from './UseOrganization.ts'
import type { OrganizationSource } from './organization.ts'
import type { BossCommandKey } from './locales.ts'
import css from './OrganizationPages.module.css'

type Translate = (key: BossCommandKey, params?: Record<string, unknown>) => string

/** What every organization page receives from its registration. */
export interface OrganizationPageInjected {
  readonly organization: OrganizationSource
  readonly t: Translate
}

const PROJECT_STATES: Readonly<Record<string, BossCommandKey>> = Object.freeze({
  active: 'state.active',
  running: 'state.active',
  resumed: 'state.resumed',
  archived: 'state.archived',
  quiet: 'state.quiet',
  failed: 'state.failed',
  closed: 'state.archived',
})

const ACTIVITY_KEYS: Readonly<Record<BossActivity, BossCommandKey>> = Object.freeze({
  active: 'activity.active',
  idle: 'activity.idle',
  blocked: 'activity.blocked',
  failed: 'activity.failed',
})

const REPORT_STATES: Readonly<Record<string, BossCommandKey>> = Object.freeze({
  ready: 'report.ready',
  failed: 'report.failed',
  blocked: 'report.blocked',
  running: 'report.running',
})

function projectState(state: string, t: Translate): string {
  const key = PROJECT_STATES[state]
  return key === undefined ? state : t(key)
}

function reportState(state: string, t: Translate): string {
  const key = REPORT_STATES[state]
  return key === undefined ? state : t(key)
}

/** Shared page chrome: a title, one line of context, and the record count. */
function Page({ title, subtitle, count, error, children }: {
  readonly title: string
  readonly subtitle: string
  readonly count: number
  readonly error: string | null
  readonly children: ReactNode
}): ReactNode {
  return (
    <div className={css.page}>
      <header className={css.head}>
        <h1>{title}</h1>
        <p>{subtitle}</p>
        <span className={css.headCount}>{count}</span>
      </header>
      <div className={css.body}>
        {error !== null && <p className={css.error} role="alert">{error}</p>}
        {children}
      </div>
    </div>
  )
}

/**
 * Every project the organization has, live work first.
 * @param props - the shared document, copy, and whether this page is showing.
 * @returns the project page.
 */
export function ProjectsPage({ organization, t, enabled = true }: OrganizationPageInjected & { readonly enabled?: boolean }): ReactNode {
  const { session, error } = useOrganization(organization, enabled)
  const rows = buildProjectRows(session)
  return (
    <Page title={t('page.projects.title')} subtitle={t('page.projects.subtitle')} count={rows.length} error={error}>
      {rows.length === 0 ? (
        <p className={css.empty}>{t('empty.projects')}</p>
      ) : (
        <ul className={css.list}>
          {rows.map(project => (
            <li key={project.id} className={css.project} data-running={project.running}>
              <div className={css.projectHead}>
                <span className={css.projectTitle} title={project.id}>{project.title}</span>
                <span className={css.projectState} data-live={project.running}>{projectState(project.state, t)}</span>
                <span className={css.projectMeta}>
                  {project.workers.length} {t('page.projects.staff')} · {project.reports} {t('page.projects.reports')}
                </span>
              </div>
              {project.workers.length > 0 && (
                <ul className={css.staff}>
                  {project.workers.map(worker => (
                    <li key={worker.id} className={css.staffRow} data-activity={worker.activity}>
                      <span className={css.dot} aria-hidden="true" />
                      <span className={css.staffName}>{worker.name}</span>
                      <span className={css.staffProject} />
                      <span className={css.staffModel} />
                      <span className={css.staffActivity}>{t(ACTIVITY_KEYS[worker.activity])}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </Page>
  )
}

/**
 * The whole roster, most actionable first.
 * @param props - the shared document, copy, and whether this page is showing.
 * @returns the staff page.
 */
export function StaffPage({ organization, t, enabled = true }: OrganizationPageInjected & { readonly enabled?: boolean }): ReactNode {
  const { session, error } = useOrganization(organization, enabled)
  const rows = buildStaffRows(session)
  return (
    <Page title={t('page.staff.title')} subtitle={t('page.staff.subtitle')} count={rows.length} error={error}>
      {rows.length === 0 ? (
        <p className={css.empty}>{t('page.staff.empty')}</p>
      ) : (
        <ul className={css.list}>
          {rows.map(worker => (
            <li key={worker.id} className={css.staffRow} data-activity={worker.activity}>
              <span className={css.dot} aria-hidden="true" />
              <span className={css.staffName} title={worker.id}>{worker.name}</span>
              <span className={css.staffProject} title={worker.project}>{worker.project}</span>
              <span className={css.staffModel} title={worker.model}>{worker.model}</span>
              <span className={css.staffActivity}>{t(ACTIVITY_KEYS[worker.activity])}</span>
            </li>
          ))}
        </ul>
      )}
    </Page>
  )
}

/**
 * Every report the Runtime kept, newest first, in full.
 * @param props - the shared document, copy, and whether this page is showing.
 * @returns the report inbox.
 */
export function ReportsPage({ organization, t, enabled = true }: OrganizationPageInjected & { readonly enabled?: boolean }): ReactNode {
  const { session, error } = useOrganization(organization, enabled)
  const rows = buildReportRows(session)
  return (
    <Page title={t('page.reports.title')} subtitle={t('page.reports.subtitle')} count={rows.length} error={error}>
      {rows.length === 0 ? (
        <p className={css.empty}>{t('empty.reports')}</p>
      ) : (
        <ul className={css.list}>
          {rows.map(report => (
            <li key={report.id} className={css.report} data-state={report.state}>
              <div className={css.reportHead}>
                <span className={css.reportState}>{reportState(report.state, t)}</span>
                {report.worker !== '' && <span className={css.reportWho}>{report.worker}</span>}
                {report.project !== '' && <span className={css.reportWhere}>{report.project}</span>}
              </div>
              <p className={css.reportBody} data-missing={!report.hasBody}>
                {report.hasBody ? report.body : t('report.summaryMissing')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Page>
  )
}
