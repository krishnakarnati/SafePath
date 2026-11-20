import { useState, type ReactNode } from 'react'
import { api } from '../../api/client'
import type { LatLng, ReportCategory, ReportCategoryKey, Segment } from '../../api/types'
import { LIGHTING_LABEL, scoreColor, rgbCss, scoreLabel } from '../../lib/colors'
import { getSessionId } from '../../lib/session'
import { formatDistance, formatPercent, toTorontoIso, torontoInputValues, torontoWallTimeToDate } from '../../lib/time'
import { btnPrimary, btnSecondary, input, label as labelCls } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'

interface ReportSegmentDialogProps {
  /** A street tapped on the map: the full form. */
  segment: Segment | null
  /** Where you are, while walking (#57): one tap on a type sends it, for now, from here. */
  here?: LatLng | null
  categories: ReportCategory[]
  onClose: () => void
  /** Shown after a report from `here` is sent (reroute, nearest help). */
  afterHere?: ReactNode
}

const COMBINED_NOTE =
  'Reports are combined with others and never shown individually. Routes only change once different people report the same place, and the effect fades over time.'

export function ReportSegmentDialog({ segment, here = null, categories, onClose, afterHere }: ReportSegmentDialogProps) {
  const [doneFor, setDoneFor] = useState<string | null>(null)
  const [street, setStreet] = useState<string | null>(null)
  const targetKey = segment ? segment.id : here ? `here:${here.lat},${here.lng}` : null
  const done = targetKey !== null && doneFor === targetKey
  // Closed from outside (e.g. after Reroute): forget the last report, so reporting again from the
  // same spot opens a fresh form (adjust state during render, no effect needed).
  if (targetKey === null && doneFor !== null) {
    setDoneFor(null)
    setStreet(null)
  }
  const close = () => {
    setDoneFor(null)
    setStreet(null)
    onClose()
  }
  const title = done
    ? 'Thanks for the report'
    : segment
      ? segment.name
        ? `Report a problem on ${segment.name}`
        : 'Report a problem here'
      : 'What do you notice here?'
  return (
    <Dialog open={targetKey !== null} onClose={close} title={title}>
      {targetKey && done && (
        <div className="space-y-4">
          {here && !segment && street && <p className="text-[15px] text-fg">Saved for {street}.</p>}
          <p className="text-sm text-muted">{COMBINED_NOTE}</p>
          {here && !segment && afterHere}
          <div className="flex justify-end">
            <button type="button" className={here && !segment && afterHere ? btnSecondary : btnPrimary} onClick={close}>
              Done
            </button>
          </div>
        </div>
      )}
      {here && !segment && !done && (
        <QuickReport
          key={targetKey}
          position={here}
          categories={categories}
          onCancel={close}
          onDone={(name) => {
            setStreet(name)
            setDoneFor(targetKey)
          }}
        />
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

const sendFromHere = (location: LatLng, category: ReportCategoryKey) =>
  api.postSegmentFeedback({ location, category, observed_at: toTorontoIso(new Date()), session_id: getSessionId() })

/** One tap sends: no map, no typing. The street is found from where you are, the time is now. */
function QuickReport({
  position,
  categories,
  onCancel,
  onDone,
}: {
  position: LatLng
  categories: ReportCategory[]
  onCancel: () => void
  onDone: (street: string | null) => void
}) {
  const [sending, setSending] = useState<ReportCategoryKey | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function send(cat: ReportCategoryKey) {
    setSending(cat)
    setError(null)
    try {
      onDone((await sendFromHere(position, cat)).name ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
      setSending(null)
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">Sent for the street you're on, as of now. Nobody else sees your report.</p>
      <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="Report type">
        {categories.map((c) => (
          <button
            key={c.key}
            type="button"
            disabled={sending !== null}
            onClick={() => void send(c.key)}
            className={`min-h-12 rounded-xl border px-3 text-left text-[15px] font-medium transition-colors duration-150 disabled:cursor-not-allowed ${
              sending === c.key
                ? 'border-accent bg-accent-soft text-fg'
                : 'border-line text-fg hover:bg-surface-2 disabled:opacity-60'
            }`}
          >
            {sending === c.key ? 'Sending…' : c.label}
          </button>
        ))}
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      <div className="flex justify-end">
        <button type="button" className={btnSecondary} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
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
