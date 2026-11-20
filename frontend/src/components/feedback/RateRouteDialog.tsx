import { useState } from 'react'
import { api } from '../../api/client'
import type { RouteKind } from '../../api/types'
import { ROUTE_KIND_LABEL } from '../../lib/colors'
import { getSessionId } from '../../lib/session'
import { btnPrimary, btnSecondary, input } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'
import { Icon } from '../ui/Icon'

interface RateRouteDialogProps {
  open: boolean
  requestId: string
  routeKind: RouteKind
  onClose: () => void
  onSubmitted: () => void
}

const LABELS = ['', 'Very uncomfortable', 'Uncomfortable', 'Okay', 'Comfortable', 'Very comfortable']

export function RateRouteDialog({ open, requestId, routeKind, onClose, onSubmitted }: RateRouteDialogProps) {
  const [rating, setRating] = useState(0)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      await api.postRouteFeedback({
        request_id: requestId,
        route_kind: routeKind,
        rating,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        session_id: getSessionId(),
      })
      setRating(0)
      setComment('')
      onSubmitted()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Rate this route"
      description={`How comfortable does the ${ROUTE_KIND_LABEL[routeKind].toLowerCase()} route look or feel to you?`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (rating > 0) void submit()
        }}
        className="space-y-4"
      >
        <fieldset>
          <legend className="sr-only">Rating from 1 to 5</legend>
          <div className="flex justify-center gap-1">
            {[1, 2, 3, 4, 5].map((n) => (
              <label
                key={n}
                className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus"
              >
                <input
                  type="radio"
                  name="rating"
                  value={n}
                  className="sr-only"
                  checked={rating === n}
                  onChange={() => setRating(n)}
                />
                <Icon
                  name="star"
                  size={34}
                  className={n <= rating ? 'fill-current text-warn' : 'text-muted'}
                  aria-hidden="true"
                />
                <span className="sr-only">
                  {n} – {LABELS[n]}
                </span>
              </label>
            ))}
          </div>
          <p className="mt-1 h-5 text-center text-sm text-muted" aria-live="polite">
            {rating > 0 ? LABELS[rating] : 'Tap a star'}
          </p>
        </fieldset>
        <label className="block">
          <span className="mb-1 block text-sm font-medium">Comment (optional)</span>
          <textarea
            className={`${input} min-h-20`}
            maxLength={1000}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="What made it feel that way?"
          />
        </label>
        {error && <p className="text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={btnPrimary} disabled={rating === 0 || busy}>
            {busy ? 'Sending…' : 'Send rating'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
