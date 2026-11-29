import { describe, expect, it } from 'vitest'
import {
  buildBossCommandView,
  buildProjectRows,
  buildReportRows,
  buildStaffRows,
  hasActiveWork,
  projectTitle,
  reportPreview,
  runningWorkerCount,
  workerActivity,
} from '../src/client/model.ts'

const session = {
  bossSession: { id: 'boss_1', state: 'active', projectIds: ['project_alpha', 'project_beta'] },
  projects: [
    { id: 'project_alpha', state: 'active' },
    { id: 'project_beta', state: 'archived' },
  ],
  workers: [
    { id: 'worker_1', projectId: 'project_alpha', displayName: '检索员', state: 'running' },
    { id: 'worker_2', projectId: 'project_alpha', displayName: '写手', state: 'waiting' },
    { id: 'worker_3', projectId: 'project_beta', state: 'offline' },
  ],
  reports: [
    { id: 'r1', projectId: 'project_alpha', workerId: 'worker_1', state: 'ready', summary: '抓取完成，得到三行标题。' },
    { id: 'r2', projectId: 'project_alpha', workerId: 'worker_2', state: 'failed', summary: '第二次重试仍然超时。' },
  ],
  attentionRequests: [
    { id: 'a1', projectId: 'project_alpha', workerId: 'worker_2', state: 'open', question: '需要确认是否继续抓取。', expectedVersion: 7 },
    { id: 'a0', projectId: 'project_alpha', workerId: 'worker_1', state: 'answered' },
  ],
}

describe('Boss command view', () => {
  it('counts running projects, total projects and open attention separately', () => {
    const view = buildBossCommandView(session)
    expect(view.counts).toEqual({ running: 1, projects: 2, attention: 1 })
  })

  it('nests each worker under its drawn project and marks activity', () => {
    const view = buildBossCommandView(session)
    const alpha = view.projects.find(project => project.id === 'project_alpha')
    expect(alpha?.workers.map(worker => [worker.name, worker.activity])).toEqual([
      ['检索员', 'active'],
      ['写手', 'blocked'],
    ])
    // The archived project is counted, not drawn.
    expect(view.projects.some(project => project.id === 'project_beta')).toBe(false)
    expect(view.closedProjects).toBe(1)
  })

  it('falls back to the worker id when the Runtime publishes no display name', () => {
    const view = buildBossCommandView({
      projects: [{ id: 'project_alpha', state: 'active' }],
      workers: [{ id: 'worker_3', projectId: 'project_alpha', state: 'waiting' }],
    })
    expect(view.projects[0]?.workers[0]?.name).toBe('worker_3')
    expect(view.attention).toEqual([])
  })

  it('reports only attention rows still waiting on the person', () => {
    const view = buildBossCommandView(session)
    expect(view.attention).toEqual([
      { id: 'a1', name: '写手', project: 'Alpha', question: '需要确认是否继续抓取。', expectedVersion: 7 },
    ])
    expect(view.counts.attention).toBe(1)
  })

  it('leaves the question empty when the Runtime kept no text', () => {
    const view = buildBossCommandView({
      projects: [{ id: 'project_alpha', state: 'active' }],
      attentionRequests: [{ id: 'a1', projectId: 'project_alpha', state: 'open' }],
    })
    expect(view.attention[0]?.question).toBe('')
  })

  it('bounds a long question without splitting a surrogate pair', () => {
    const view = buildBossCommandView({
      projects: [{ id: 'project_alpha', state: 'active' }],
      attentionRequests: [{ id: 'a1', projectId: 'project_alpha', state: 'open', question: '问'.repeat(600) }],
    })
    const question = view.attention[0]?.question ?? ''
    expect(question.length).toBeLessThanOrEqual(240)
    expect(question.endsWith('…')).toBe(true)
  })

  it('shows reports newest first and bounds each preview', () => {
    const view = buildBossCommandView(session)
    expect(view.reports.map(report => report.id)).toEqual(['r2', 'r1'])
    expect(view.reports[0]?.body).toBe('第二次重试仍然超时。')
    expect(view.reports[0]?.project).toBe('Alpha')
    expect(view.reports[0]?.worker).toBe('写手')
  })

  it('leaves a report body empty when the Runtime retained none', () => {
    const view = buildBossCommandView({
      projects: [{ id: 'project_alpha', state: 'active' }],
      reports: [{ id: 'r1', projectId: 'project_alpha', state: 'ready' }],
    })
    expect(view.reports[0]?.body).toBe('')
  })

  it('bounds a long report without splitting the sentence', () => {
    const preview = reportPreview('一'.repeat(300), 20)
    expect(preview.length).toBeLessThanOrEqual(20)
    expect(preview.endsWith('…')).toBe(true)
  })

  it('collapses whitespace in a report body', () => {
    expect(reportPreview('第一行\n\n第二行   第三行')).toBe('第一行 第二行 第三行')
  })

  it('renders empty rather than inventing rows for a missing session', () => {
    const view = buildBossCommandView(undefined)
    expect(view.counts).toEqual({ running: 0, projects: 0, attention: 0 })
    expect(view.projects).toEqual([])
    expect(hasActiveWork(view)).toBe(false)
  })

  it('reads a project id as a label, not as an address', () => {
    expect(projectTitle('project_baidu_hotsearch_top3')).toBe('Baidu Hotsearch Top3')
    // A minted hex id has no words: a short reference reads better than a digest.
    expect(projectTitle('project_3d6d95b7fcd585377d59deec')).toBe('未命名项目 · 3d6d95')
    expect(projectTitle('project_alpha')).toBe('Alpha')
  })

  it('treats an offboarded worker as retired, not as a failure', () => {
    const view = buildBossCommandView({
      projects: [{ id: 'project_alpha', state: 'active' }],
      workers: [
        { id: 'w1', projectId: 'project_alpha', state: 'offboarded' },
        { id: 'w2', projectId: 'project_alpha', state: 'cancelled' },
      ],
    })
    expect(view.projects[0]?.workers.map(worker => worker.activity)).toEqual(['idle', 'failed'])
  })

  it('classifies worker states into the four activities a reader acts on', () => {
    expect(workerActivity('running')).toBe('active')
    expect(workerActivity('waiting')).toBe('blocked')
    expect(workerActivity('attention')).toBe('blocked')
    expect(workerActivity('failed')).toBe('failed')
    expect(workerActivity('offline')).toBe('idle')
    expect(workerActivity('offboarded')).toBe('idle')
    expect(workerActivity('done')).toBe('idle')
  })

  it('draws live work and summarizes the archive instead of listing it', () => {
    const view = buildBossCommandView({
      projects: [
        { id: 'project_closed', state: 'archived' },
        { id: 'project_live', state: 'active' },
      ],
    })
    expect(view.projects.map(project => project.id)).toEqual(['project_live'])
    expect(view.closedProjects).toBe(1)
    // The archive is still counted: the board summarizes it, it does not hide it.
    expect(view.counts.running).toBe(1)
    expect(view.counts.projects).toBe(2)
  })

  it('draws a closed project that still has a worker waiting on a person', () => {
    const view = buildBossCommandView({
      projects: [{ id: 'project_closed', state: 'archived' }],
      workers: [{ id: 'w1', projectId: 'project_closed', state: 'waiting' }],
    })
    expect(view.projects.map(project => project.id)).toEqual(['project_closed'])
    expect(view.closedProjects).toBe(0)
  })

  it('counts only running workers, not every worker', () => {
    const view = buildBossCommandView(session)
    expect(runningWorkerCount(view)).toBe(1)
    expect(hasActiveWork(view)).toBe(true)
  })
})

describe('Organization pages', () => {
  const workers = [
    { id: 'w1', projectId: 'project_alpha', displayName: '写手', state: 'waiting', model: { providerId: 'magpie', modelId: 'm-c' } },
    { id: 'w2', projectId: 'project_alpha', displayName: '检索员', state: 'running' },
    { id: 'w3', projectId: 'project_beta', state: 'offboarded' },
  ]
  const projects = [
    { id: 'project_beta', state: 'archived' },
    { id: 'project_alpha', state: 'active' },
  ]
  const reports = [
    { id: 'r1', projectId: 'project_alpha', workerId: 'w1', state: 'ready', summary: '第一份' },
    { id: 'r2', projectId: 'project_alpha', workerId: 'w2', state: 'failed' },
  ]

  it('lists every project with live work first, not only the alarmable ones', () => {
    const rows = buildProjectRows({ projects, workers, reports })
    expect(rows.map(row => row.id)).toEqual(['project_alpha', 'project_beta'])
    expect(rows[0]).toMatchObject({ running: true, reports: 2 })
    expect(rows[0]?.workers.map(worker => worker.name)).toEqual(['写手', '检索员'])
    expect(rows[1]).toMatchObject({ running: false, reports: 0 })
  })

  it('orders staff by what a reader can act on and shows the model', () => {
    const rows = buildStaffRows({ projects, workers })
    // Waiting on a person, then working, then retired.
    expect(rows.map(row => [row.name, row.activity])).toEqual([
      ['写手', 'blocked'],
      ['检索员', 'active'],
      ['w3', 'idle'],
    ])
    expect(rows[0]?.model).toBe('m-c')
    expect(rows[0]?.project).toBe('Alpha')
  })

  it('lists reports newest first and marks a missing body instead of inventing one', () => {
    const rows = buildReportRows({ projects, workers, reports })
    expect(rows.map(row => row.id)).toEqual(['r2', 'r1'])
    expect(rows[1]).toMatchObject({ body: '第一份', hasBody: true, worker: '写手', project: 'Alpha' })
    expect(rows[0]).toMatchObject({ hasBody: false, body: '' })
  })

  it('renders empty rather than placeholder rows for a missing document', () => {
    expect(buildProjectRows(undefined)).toEqual([])
    expect(buildStaffRows(undefined)).toEqual([])
    expect(buildReportRows(undefined)).toEqual([])
  })
})
