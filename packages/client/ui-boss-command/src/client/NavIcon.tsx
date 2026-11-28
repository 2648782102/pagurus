/** The three organization navigation glyphs; the sidebar owns the row around them. */
import type { ReactNode } from 'react'
import {
  IconFolderOpenOutlineRegular, IconUsersOutlineRegular, IconChecklistOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/** Panel id the projects glyph belongs to. */
export const PROJECTS_PANEL_ID = 'projects'
/** Panel id the staff glyph belongs to. */
export const STAFF_PANEL_ID = 'staff'
/** Panel id the reports glyph belongs to. */
export const REPORTS_PANEL_ID = 'reports'

/**
 * Draw the glyph for one organization panel.
 * @param props - the sidebar's icon share: requested edge and whether the panel is selected.
 * @returns the icon element.
 */
export function ProjectsNavIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconFolderOpenOutlineRegular size={size} />
}

/**
 * Draw the staff glyph.
 * @param props - the sidebar's icon share.
 * @returns the icon element.
 */
export function StaffNavIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconUsersOutlineRegular size={size} />
}

/**
 * Draw the reports glyph.
 * @param props - the sidebar's icon share.
 * @returns the icon element.
 */
export function ReportsNavIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconChecklistOutlineRegular size={size} />
}
