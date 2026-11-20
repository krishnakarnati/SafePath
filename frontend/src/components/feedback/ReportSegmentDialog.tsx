import { useState } from 'react'
import { api } from '../../api/client'
import type { ReportCategory, ReportCategoryKey, Segment } from '../../api/types'
import { LIGHTING_LABEL, scoreColor, rgbCss, scoreLabel } from '../../lib/colors'
import { getSessionId } from '../../lib/session'
import { formatDistance, formatPercent, toTorontoIso, torontoInputValues, torontoWallTimeToDate } from '../../lib/time'
import { btnPrimary, btnSecondary, input, label as labelCls } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'

interface ReportSegmentDialogProps {
  segment: Segment | null
  categories: ReportCategory[]
  onClose: () => void
}

export function ReportSegmentDialog({ segment, categories, onClose }: ReportSegmentDialogProps) {
  const [doneFor, setDoneFor] = useState<string | null>(null)
  const done = segment !== null && doneFor === segment.id
  const close = () => {
    setDoneFor(null)
    onClose()
  }
  const title = done ? 'Thanks for the report' : segment?.name ? `Report a problem on ${segment.name}` : 'Report a problem here'
  return (
    <Dialog open={segment !== null} onClose={close} title={title}>
      {segment && done && (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Reports are combined with others. They only affect routing after several independent reports, fade over time, and are
            never shown individually.
          </p>
          <div className="flex justify-end">
            <button type="button" className={btnPrimary} onClick={close}>
              Done
            </button>
          </div>
        </div>
      )}
      {segment && !done && (
        // Keyed by segment so every segment starts with a fresh form.
        <ReportForm
          key={segment.id}
          segment={segment}
          categories={categories}
          onCancel={close}
          onDone={() => setDoneFor(segment.id)}
        />
      )}
    </Dialog>
  )
}

function ReportForm({
  segment,
  categories,
  onCancel,
  onDone,
}: {
  segment: Segment
  categories: ReportCategory[]
  onCancel: () => void
  onDone: () => void
}) {
  const [category, setCategory] = useState<ReportCategoryKey | null>(null)
  const [when, setWhen] = useState(() => torontoInputValues(new Date()))
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(seg: Segment, cat: ReportCategoryKey) {
    const at = torontoWallTimeToDate(when.date, when.time) ?? new Date()
    setBusy(true)
    setError(null)
    try {
      await api.postSegmentFeedback({
        segment_id: seg.id,
        category: cat,
        observed_at: toTorontoIso(at),
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        session_id: getSessionId(),
      })
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (category) void submit(segment, category)
      }}
    >
      <div className="flex items-center gap-3 rounded-xl bg-surface-2 p-3 text-sm">
        <span
          className="h-8 w-1.5 shrink-0 rounded-full"
          style={{ background: rgbCss(scoreColor(segment.score)) }}
          aria-hidden="true"
        />
        <div>
          <p className="font-medium">
            {scoreLabel(segment.score)} · {LIGHTING_LABEL[segment.lighting]}
            {segment.lighting !== 'none' && ` (${formatPercent(segment.lit_fraction)} of this stretch)`}
          </p>
          <p className="text-xs text-muted">
            {formatDistance(segment.length_m)} · {segment.open_businesses} open business
            {segment.open_businesses === 1 ? '' : 'es'} nearby
          </p>
        </div>
      </div>

      <fieldset>
        <legend className={labelCls}>What did you notice?</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {categories.map((c) => (
            <label
              key={c.key}
              className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm ${
                category === c.key ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2'
              }`}
            >
              <input
                type="radio"
                name="category"
                value={c.key}
                checked={category === c.key}
                onChange={() => setCategory(c.key)}
                className="accent-[var(--accent)]"
              />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="grid grid-cols-2 gap-2">
        <legend className={labelCls}>When</legend>
        <input
          type="date"
          aria-label="Date"
          className={input}
          value={when.date}
          onChange={(e) => e.target.value && setWhen({ ...when, date: e.target.value })}
        />
        <input
          type="time"
          aria-label="Time"
          className={input}
          value={when.time}
          onChange={(e) => e.target.value && setWhen({ ...when, time: e.target.value })}
        />
      </fieldset>

      <label className="block">
        <span className={labelCls}>Comment (optional)</span>
        <textarea
          className={`${input} min-h-20`}
          maxLength={1000}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="Describe the place, not the people."
        />
      </label>
      {error && <p className="text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className={btnPrimary} disabled={!category || busy}>
          {busy ? 'Sending…' : 'Send report'}
        </button>
      </div>
    </form>
  )
}
