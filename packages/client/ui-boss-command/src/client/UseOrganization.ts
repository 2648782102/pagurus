/**
 * Subscribe one surface to the shared organization source.
 *
 * The first mount retains the poller and the last unmount releases it, so a
 * hidden panel costs nothing while the visible ones share one request per tick.
 */
import { useEffect, useState } from 'react'
import type { OrganizationSnapshot, OrganizationSource } from './organization.ts'

/**
 * Read the organization document for one surface.
 * @param source - the shared source.
 * @param enabled - false while this surface is not visible.
 * @returns the current document state; `idle` while disabled.
 */
export function useOrganization(source: OrganizationSource, enabled: boolean): OrganizationSnapshot {
  const [snapshot, setSnapshot] = useState<OrganizationSnapshot>(source.snapshot.getSnapshot())

  useEffect(() => {
    if (!enabled) return
    setSnapshot(source.snapshot.getSnapshot())
    const unsubscribe = source.snapshot.subscribe(() => { setSnapshot(source.snapshot.getSnapshot()) })
    const release = source.retain()
    return () => {
      unsubscribe()
      release()
    }
  }, [source, enabled])

  return snapshot
}
