/**
 * Browser half: the Boss board beside the conversation, and the organization as
 * three centre panels.
 *
 * Two kinds of surface read one document:
 *
 * - The board is a right-Sidebar tab, so it stays visible while the person
 *   keeps talking.
 * - Projects, Staff, and Reports are `main` panels, reached from the sidebar,
 *   for the times a reader came to look something up rather than to watch.
 *
 * All four mount the same `OrganizationSource`, so a tick costs one request and
 * no two surfaces can disagree about the state of the organization.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { BossCommandPanel, BossCommandTitle } from './BossCommandPanel.tsx'
import { BOSS_COMMAND_ID, bossCommandDefinition } from './definition.ts'
import { ProjectsPage, ReportsPage, StaffPage } from './OrganizationPages.tsx'
import { PROJECTS_PANEL_ID, REPORTS_PANEL_ID, STAFF_PANEL_ID, ProjectsNavIcon, ReportsNavIcon, StaffNavIcon } from './NavIcon.tsx'
import { createOrganizationSource } from './organization.ts'
import { en, zh, type BossCommandKey } from './locales.ts'

/** This package's copy namespace. */
const NS = 'bossCommand'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Boss board and organization page copy. */
    bossCommand: BossCommandKey
  }
}

/** Services the surfaces need: both slot registries and copy. */
export const inject = ['slots', 'locale', 'sidebarRightTabs', 'layout']

/**
 * Client plugin body: register the board, its three sibling pages, and their
 * navigation rows over one shared organization document.
 * @param ctx - client root context carrying the registries and copy.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  /*
   * One source for every surface. Its first retain starts the poll and its last
   * release stops it, so a deployment that only ever opens the board pays for
   * the board, and one that never opens any of them pays nothing.
   */
  const organization = createOrganizationSource()

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-boss-command: dictionaries')
  ctx.effect(
    () => ctx.sidebarRightTabs.register(bossCommandDefinition(() => t('tab.title'), () => t('tab.description'))),
    'ui-boss-command: tab type',
  )
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: BOSS_COMMAND_ID,
    locale: NS,
    inject: () => ({ organization, t }),
  }, BossCommandPanel as never)), 'ui-boss-command: board body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: BOSS_COMMAND_ID,
    locale: NS,
  }, BossCommandTitle)), 'ui-boss-command: board title')

  // Three centre pages; each is one registration into `main` plus its sidebar row.
  const pages = [
    { id: PROJECTS_PANEL_ID, order: 10, label: 'nav.projects', Page: ProjectsPage, Icon: ProjectsNavIcon },
    { id: STAFF_PANEL_ID, order: 20, label: 'nav.staff', Page: StaffPage, Icon: StaffNavIcon },
    { id: REPORTS_PANEL_ID, order: 30, label: 'nav.reports', Page: ReportsPage, Icon: ReportsNavIcon },
  ] as const
  for (const page of pages) {
    ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: page.id as MainPanelId,
      locale: NS,
      inject: () => ({ organization, t, enabled: true }),
    }, page.Page as never)), `ui-boss-command: ${page.id} page`)
    ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: page.id,
      order: page.order,
      locale: NS,
      label: () => t(page.label),
    }, page.Icon)), `ui-boss-command: ${page.id} row`)
  }
}
