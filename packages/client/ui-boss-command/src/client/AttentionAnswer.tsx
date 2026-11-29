/**
 * Answer one open request without leaving the board.
 *
 * The question is already here; making the reader reopen a conversation to
 * retype the answer is what let requests sit unanswered. This row keeps the
 * request's own version, so a board that went stale fails loudly instead of
 * settling a question that has already moved on.
 */
import { useState, type ReactNode } from 'react'
import type { OrganizationSource } from './organization.ts'
import type { BossCommandKey } from './locales.ts'
import css from './BossCommandPanel.module.css'

type Translate = (key: BossCommandKey, params?: Record<string, unknown>) => string

/** One open request's draft state, keyed by its id. */
export function AttentionAnswer({
  attentionId, expectedVersion, organization, t,
}: {
  readonly attentionId: string
  readonly expectedVersion: number
  readonly organization: OrganizationSource
  readonly t: Translate
}): ReactNode {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trimmed = draft.trim()
  const submit = (): void => {
    if (busy || trimmed === '') return
    setBusy(true)
    setError(null)
    void organization.answer(attentionId, expectedVersion, trimmed)
      .then(() => { setDraft('') })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => { setBusy(false) })
  }
  return (
    <div className={css.answer}>
      <textarea
        className={css.answerInput}
        value={draft}
        rows={2}
        aria-label={t('attention.answerLabel')}
        placeholder={t('attention.answerPlaceholder')}
        onChange={(event) => { setDraft(event.target.value) }}
        onKeyDown={(event) => {
          // Enter sends; Shift+Enter is a newline for an answer that needs one.
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            submit()
          }
        }}
      />
      <div className={css.answerRow}>
        {error !== null && <span className={css.answerError} role="alert">{error}</span>}
        <button
          type="button"
          className={css.answerButton}
          disabled={busy || trimmed === ''}
          onClick={submit}
        >
          {busy ? t('attention.answering') : t('attention.answer')}
        </button>
      </div>
    </div>
  )
}
