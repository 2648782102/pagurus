/**
 * Browser half: register the Boss board as a right-Sidebar tab type.
 *
 * The type reaches the column through its public path only — the definition into
 * `ctx.sidebarRightTabs`, the body and title into the keyed seats under the
 * definition's id — so this package depends on the Sidebar's contract and never
 * on its store. The board reads one Host-forwarded projection, which keeps the
 * Runtime's own port out of the page.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { BossCommandPanel, BossCommandTitle } from './BossCommandPanel.tsx'
import { BOSS_COMMAND_ID, bossCommandDefinition } from './definition.ts'
import { en, zh, type BossCommandKey } from './locales.ts'

/** This package's copy namespace. */
const NS = 'bossCommand'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Boss board copy. */
    bossCommand: BossCommandKey
  }
}

/** Services the board needs: the tab registry, the slot registry, and copy. */
export const inject = ['slots', 'locale', 'sidebarRightTabs']

/**
 * Client plugin body: register the type, its body, its chip title, and its copy.
 * @param ctx - client root context carrying the registry and copy.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-boss-command: dictionaries')
  ctx.effect(
    () => ctx.sidebarRightTabs.register(bossCommandDefinition(() => t('tab.title'), () => t('tab.description'))),
    'ui-boss-command: tab type',
  )
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: BOSS_COMMAND_ID,
    locale: NS,
    inject: (): { t: typeof t } => ({ t }),
  }, BossCommandPanel as never)), 'ui-boss-command: body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: BOSS_COMMAND_ID,
    locale: NS,
  }, BossCommandTitle)), 'ui-boss-command: title')
}
