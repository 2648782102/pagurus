import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import css from './Brand.module.css'

/**
 * Render the official mark with the presentation requested by its host surface.
 * @param props - Host-supplied mark presentation.
 * @returns the product mark.
 */
export function OfficialBrandMark({ size }: SidebarBrandMarkOwnerProps) {
  /*
   * The vendored whale is another product's identity. This deployment ships a
   * plain monogram instead: a letter drawn at the requested size, in the same
   * ink the sidebar already uses, so the mark follows the theme without an
   * image asset or a second palette.
   */
  return (
    <span
      aria-hidden="true"
      className={css.mark}
      style={{ width: size, height: size, fontSize: size * 0.62 }}
    >
      P
    </span>
  )
}

/**
 * Render the official name artwork without its independently slotted mark.
 * @returns the product name.
 */
export function OfficialBrandName() {
  return <span className={css.name}>Pagurus</span>
}
