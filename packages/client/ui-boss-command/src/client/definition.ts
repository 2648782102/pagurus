/** Stage one of the boss board's tab type registration: what it IS. */
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'

/** This implementation's identity in the tab system. */
export const BOSS_COMMAND_ID = '@deepseek-ai/dsh-client-ui-boss-command'

/** The tab kind a board page opens under. */
export const BOSS_COMMAND_KIND = 'boss-command'

/**
 * The board's registry definition.
 * @param title - bound copy, read on every chip render.
 * @param description - the guide card's one line.
 * @returns the definition to register.
 */
export function bossCommandDefinition(title: () => string, description: () => string): SidebarRightTabDefinition {
  return {
    id: BOSS_COMMAND_ID,
    kind: BOSS_COMMAND_KIND,
    priority: 'builtin',
    home: true,
    title,
    guide: [{ id: 'board', order: 5, title, description }],
  }
}
