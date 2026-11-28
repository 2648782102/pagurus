/**
 * Reads the Boss board's organization session.
 *
 * The board has no Remote namespace of its own: the Host forwards the Runtime's
 * published projection under one same-origin GET (`/v1/boss-command`), so this
 * is one plain request rather than a second API surface. Polling is deliberate —
 * the Runtime publishes a snapshot, not a stream, and a few seconds is enough
 * for a status board while a reply is being produced.
 */
import { useEffect, useState } from 'react'
import type { OrganizationSession } from './model.ts'

export interface BossSessionState {
  readonly status: 'loading' | 'ready' | 'error'
  readonly session: OrganizationSession | undefined
  readonly error: string | null
}

/** The Host path the session controller registers. */
const BOSS_COMMAND_PATH = '/v1/boss-command'

/** Poll cadence: a board is read, not watched frame by frame. */
const POLL_MS = 4_000

/**
 * Subscribe to the organization session.
 * @param enabled - false while the board is not the visible tab, so a hidden
 *   board polls nothing.
 * @returns the latest published session and its read state.
 */
export function useBossSession(enabled: boolean): BossSessionState {
  const [state, setState] = useState<BossSessionState>({ status: 'loading', session: undefined, error: null })

  useEffect(() => {
    if (!enabled) return
    let active = true
    const controller = new AbortController()

    const read = (): void => {
      void fetch(BOSS_COMMAND_PATH, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      })
        .then(async (response) => {
          if (!response.ok) throw new Error(`organization session ${response.status}`)
          const body = (await response.json()) as OrganizationSession
          if (!active) return
          setState({ status: 'ready', session: body, error: null })
        })
        .catch((cause: unknown) => {
          if (!active || controller.signal.aborted) return
          setState(previous => ({
            status: 'error',
            session: previous.session,
            error: cause instanceof Error ? cause.message : String(cause),
          }))
        })
    }

    read()
    const timer = window.setInterval(read, POLL_MS)
    return () => {
      active = false
      controller.abort()
      window.clearInterval(timer)
    }
  }, [enabled])

  return state
}
