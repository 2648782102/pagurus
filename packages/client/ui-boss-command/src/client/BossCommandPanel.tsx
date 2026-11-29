/**
 * The Boss board.
 *
 * One screen answering "what is my organisation doing right now": the counts,
 * the projects with their workers, anything waiting on a person, and the latest
 * reports. Every row is a published fact; nothing here derives a claim the
 * Runtime did not make.
 */
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import {
  buildBossCommandView, hasActiveWork, runningWorkerCount,
  type BossActivity,
} from './model.ts'
import { AttentionAnswer } from './AttentionAnswer.tsx'
import type { OrganizationSource } from './organization.ts'
import { useOrganization } from './UseOrganization.ts'
import type { BossCommandKey } from './locales.ts'
import css from './BossCommandPanel.module.css'

type Translate = (key: BossCommandKey, params?: Record<string, unknown>) => string

/** Project states as the board names them; an unknown state reads as itself. */
const PROJECT_STATES: Readonly<Record<string, BossCommandKey>> = Object.freeze({
  active: 'state.active',
  running: 'state.active',
  resumed: 'state.resumed',
  archived: 'state.archived',
  quiet: 'state.quiet',
  failed: 'state.failed',
})

const ACTIVITY_KEYS: Readonly<Record<BossActivity, BossCommandKey>> = Object.freeze({
  active: 'activity.active',
  idle: 'activity.idle',
  blocked: 'activity.blocked',
  failed: 'activity.failed',
})

/** Report states as the board names them. */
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

/**
 * Draw the board from the Host's forwarded projection.
 * @param props - whether the tab is visible (a hidden board polls nothing) and copy.
 * @returns the board surface.
 */
export function BossCommandPanel({
  enabled = true, t, organization,
}: {
  readonly enabled?: boolean
  /** The shared organization document every surface reads. */
  readonly organization: OrganizationSource
} & PropsLocale<'bossCommand'>): ReactNode {
  const { status, session, error } = useOrganization(organization, enabled)
  const view = buildBossCommandView(session)
  return (
    <div className={css.panel} data-boss-command>
      <header className={css.head}>
        <div className={css.titleRow}>
          <span className={css.liveDot} data-live={hasActiveWork(view) || undefined} aria-hidden="true" />
          <h2>{t('tab.title')}</h2>
          {status === 'loading' && <span className={css.loading}>{t('head.loading')}</span>}
        </div>
        <p>{t('head.subtitle')}</p>
      </header>

      <dl className={css.counts}>
        <div>
          <dt>{t('counts.running')}</dt>
          <dd>{runningWorkerCount(view)}</dd>
        </div>
        <div>
          <dt>{t('counts.projects')}</dt>
          <dd>{view.counts.projects}</dd>
        </div>
        <div data-alert={view.counts.attention > 0 || undefined}>
          <dt>{t('counts.attention')}</dt>
          <dd>{view.counts.attention}</dd>
        </div>
      </dl>

      {error !== null && <p className={css.error} role="alert">{t('error.read')}：{error}</p>}

      <Section title={t('section.attention')} count={view.attention.length}>
        {view.attention.length === 0 ? (
          <p className={css.empty}>{t('empty.attention')}</p>
        ) : (
          <ul className={css.attention}>
            {view.attention.map(item => (
              <li key={item.id}>
                <strong>{item.name}</strong>
                {item.project !== '' && <span>{item.project}</span>}
                {item.question !== ''
                  ? <p>{item.question}</p>
                  : <p className={css.questionMissing}>{t('attention.noQuestion')}</p>}
                <AttentionAnswer
                  attentionId={item.id}
                  expectedVersion={item.expectedVersion}
                  organization={organization}
                  t={t}
                />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t('section.projects')} count={view.projects.length}>
        {view.projects.length === 0 ? (
          <p className={css.empty}>{t('empty.projects')}</p>
        ) : (
          <ul className={css.projects}>
            {view.projects.map(project => (
              <li key={project.id} className={css.project} data-state={project.state}>
                <header>
                  <strong title={project.id}>{project.title}</strong>
                  <span>{projectState(project.state, t)}</span>
                </header>
                {project.workers.length > 0 && (
                  <ul className={css.workers}>
                    {project.workers.map(worker => (
                      <li key={worker.id} data-activity={worker.activity}>
                        <span className={css.workerDot} aria-hidden="true" />
                        <span className={css.workerName}>{worker.name}</span>
                        <span className={css.workerState}>{t(ACTIVITY_KEYS[worker.activity])}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
        {view.closedProjects > 0 && (
          <p className={css.footnote}>{t('projects.closed', { count: view.closedProjects })}</p>
        )}
      </Section>

      <Section title={t('section.reports')} count={view.reports.length}>
        {view.reports.length === 0 ? (
          <p className={css.empty}>{t('empty.reports')}</p>
        ) : (
          <ul className={css.reports}>
            {view.reports.map(report => (
              <li key={report.id} data-state={report.state}>
                <div className={css.reportHead}>
                  <span className={css.reportState}>{reportState(report.state, t)}</span>
                  {report.worker !== '' && <span className={css.reportWho}>{report.worker}</span>}
                  {report.project !== '' && <span className={css.reportWhere}>{report.project}</span>}
                </div>
                <p>{report.body === '' ? t('report.summaryMissing') : report.body}</p>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}

/** One titled block; the count is a reading aid, not a badge. */
function Section({ title, count, children }: {
  readonly title: string
  readonly count: number
  readonly children: ReactNode
}): ReactNode {
  return (
    <section className={css.section}>
      <h3>
        <span>{title}</span>
        {count > 0 && <span className={css.sectionCount}>{count}</span>}
      </h3>
      {children}
    </section>
  )
}

/** The tab chip's text. */
export function BossCommandTitle({ t }: PropsLocale<'bossCommand'>): ReactNode {
  return <>{t('tab.title')}</>
}
