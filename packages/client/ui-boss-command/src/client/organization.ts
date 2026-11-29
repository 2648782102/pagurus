/**
 * The organization projection, read once and shared.
 *
 * The board, the project list, the staff list, and the report inbox all read
 * the same published document. Holding one poller for all of them means four
 * surfaces cost one request per tick rather than four, and they can never
 * disagree about the state of the organization.
 */
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { OrganizationSession } from './model.ts'

/** The Host path the session controller registers. */
const BOSS_COMMAND_PATH = '/v1/boss-command'

/** Poll cadence: a board is read, not watched frame by frame. */
const POLL_MS = 4_000

/** One read of the organization document. */
export interface OrganizationSnapshot {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly session: OrganizationSession | undefined
  readonly error: string | null
}

const IDLE: OrganizationSnapshot = { status: 'idle', session: undefined, error: null }

/** A shared poller every organization surface reads through. */
export interface OrganizationSource {
  /** The current document, with the same object identity until it changes. */
  readonly snapshot: ObservableSnapshot<OrganizationSnapshot>
  /**
   * Count one surface as reading; the poller runs while the count is positive.
   * @returns a release for that surface's lifetime.
   */
  retain(): () => void
  /**
   * Read immediately, outside the poll cadence.
   * @returns completion once the read settled.
   */
  refresh(): Promise<void>
  /**
   * Answer one open request and read the organization again.
   *
   * The write is the Host's, not this package's: the board only knows the one
   * path the session controller forwards, so the answer travels beside the
   * decision it settles instead of being reconstructed from the question.
   * @param attentionId - the request being answered.
   * @param expectedVersion - the version the reader saw.
   * @param answer - the person's words.
   * @returns completion; a rejected write keeps the previous document.
   */
  answer(attentionId: string, expectedVersion: number, answer: string): Promise<void>
}

/**
 * Create the shared organization poller.
 * @returns the source; the first retention starts the polling.
 */
export function createOrganizationSource(): OrganizationSource {
  const store = createSnapshotStore<OrganizationSnapshot>(IDLE)
  let retained = 0
  let timer: number | undefined
  let inflight: AbortController | undefined

  const read = async (): Promise<void> => {
    inflight?.abort()
    const controller = new AbortController()
    inflight = controller
    if (store.getSnapshot().status === 'idle') store.set({ ...IDLE, status: 'loading' })
    try {
      const response = await fetch(BOSS_COMMAND_PATH, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      })
      if (!response.ok) throw new Error(`organization session ${response.status}`)
      const session = (await response.json()) as OrganizationSession
      if (controller.signal.aborted) return
      store.set({ status: 'ready', session, error: null })
    } catch (cause) {
      if (controller.signal.aborted) return
      store.set({
        // A failed read keeps the last good document: a board that blanks on one
        // dropped request reports a problem the organization does not have.
        status: 'error',
        session: store.getSnapshot().session,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      if (inflight === controller) inflight = undefined
    }
  }

  const stop = (): void => {
    if (timer !== undefined) window.clearInterval(timer)
    timer = undefined
    inflight?.abort()
    inflight = undefined
  }

  return {
    snapshot: {
      getSnapshot: () => store.getSnapshot(),
      subscribe: listener => store.subscribe(listener),
    },
    retain: () => {
      retained += 1
      if (retained === 1) {
        void read()
        timer = window.setInterval(() => { void read() }, POLL_MS)
      }
      let released = false
      return () => {
        if (released) return
        released = true
        retained -= 1
        if (retained === 0) stop()
      }
    },
    refresh: read,
    answer: async (attentionId, expectedVersion, answer) => {
      const response = await fetch(
        `/v1/boss-command/attention/${encodeURIComponent(attentionId)}/answer`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ expectedVersion, answer }),
        },
      )
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(`answer failed with ${response.status}${detail === '' ? '' : `: ${detail.slice(0, 160)}`}`)
      }
      await read()
    },
  }
}
