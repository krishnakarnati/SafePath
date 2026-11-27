import { useMapsLibrary } from '@vis.gl/react-google-maps'
import { useEffect, useRef, useState } from 'react'
import { api, isAbortError } from '../../api/client'
import type { AskResponse, Bounds, LatLng } from '../../api/types'
import { track } from '../../lib/analytics'
import { findPlace, findPlaces, needsHome, searchCentre, type FoundPlaces } from '../../lib/ask'
import { getPosition, permissionState } from '../../lib/location'
import { startRecording, toBase64, type Recording } from '../../lib/recorder'
import { getSessionId } from '../../lib/session'
import { btnPrimary, btnSecondary, btnText } from '../ui/buttons'
import { Dialog } from '../ui/Dialog'
import { Icon } from '../ui/Icon'
import { HomeForm } from './Home'

const EXAMPLE = '“Open Buddy Matching” or “Always prefer well-lit cycling routes”'
const OTHER = 'I couldn’t match that to a SafePath action. Try naming a place, changing a setting, or opening a panel.'
const UNCLEAR = 'I couldn’t work out what you wanted SafePath to do. Try naming a place, changing a setting, or opening a panel.'
const NOTHING = 'I didn’t catch that. Try again a little closer to the microphone.'
const OFFLINE = 'You’re offline. Spoken requests need a connection.'

type Step =
  | { kind: 'starting' }
  | { kind: 'listening' }
  | { kind: 'busy'; heard?: string }
  | { kind: 'message'; message: string; heard?: string }
  | { kind: 'home'; answer: AskResponse }
  | { kind: 'danger'; answer: AskResponse }

function micMessage(err: unknown): string | null {
  if (!(err instanceof DOMException)) return null
  if (err.name === 'NotAllowedError' || err.name === 'SecurityError') {
    return 'The microphone is off for SafePath. Turn it on in your settings, or search for a place.'
  }
  if (err.name === 'NotFoundError') return 'No microphone was found. Search for a place instead.'
  return null
}

/**
 * Spoken requests: listens as soon as it opens, Gemini understands the command, and the planner applies
 * the requested trip, setting, or app navigation. Apart from what the person said, everything shown is
 * the app's own wording. The recording is never kept.
 */
export function AskDialog({
  open,
  onClose,
  maxSeconds,
  home,
  onHome,
  center,
  bounds,
  start,
  lastPosition,
  onApply,
}: {
  open: boolean
  onClose: () => void
  maxSeconds: number
  home: LatLng | null
  onHome: (home: LatLng) => void
  center: LatLng
  bounds: Bounds | null
  /** The trip's start, and where the device was last found: places a request names are looked for around them. */
  start: LatLng | null
  lastPosition: LatLng | null
  onApply: (answer: AskResponse, found: FoundPlaces) => void
}) {
  const places = useMapsLibrary('places')
  const [step, setStep] = useState<Step>({ kind: 'starting' })
  const [level, setLevel] = useState(0)
  const recording = useRef<Recording | null>(null)
  const abort = useRef<AbortController | null>(null)
  // As they are when a request comes back, not when listening started: a location may have come in meanwhile.
  const whereFrom = useRef({ start, lastPosition })
  useEffect(() => {
    whereFrom.current = { start, lastPosition }
  }, [start, lastPosition])

  const find = (query: string, around: LatLng | null) => findPlace(query, around, places, bounds, center)

  const proceed = async (answer: AskResponse, homeNow: LatLng | null, signal: AbortSignal) => {
    const heard = answer.heard || undefined
    if (answer.intent === 'control') {
      onApply(answer, { stops: [] })
      onClose()
      return
    }
    if (answer.intent !== 'walk') {
      return setStep({ kind: 'message', heard, message: !heard ? NOTHING : answer.intent === 'other' ? OTHER : UNCLEAR })
    }
    if (needsHome(answer, homeNow)) return setStep({ kind: 'home', answer })
    setStep({ kind: 'busy', heard })
    const near = await searchCentre(answer, whereFrom.current.start, whereFrom.current.lastPosition, {
      allowed: async () => (await permissionState()) === 'granted',
      position: getPosition,
    })
    if (signal.aborted) return
    const found = await findPlaces(answer, homeNow, find, near)
    if (signal.aborted) return
    onApply(answer, found)
    onClose()
  }

  const run = async (go: (signal: AbortSignal) => Promise<void>) => {
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    try {
      await go(controller.signal)
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return
      setStep({ kind: 'message', message: micMessage(err) ?? (err instanceof Error ? err.message : String(err)) })
    }
  }

  const listen = () => {
    recording.current?.cancel()
    // Nothing said offline could be understood, so say so before anyone speaks.
    if (!navigator.onLine) return setStep({ kind: 'message', message: OFFLINE })
    setStep({ kind: 'starting' })
    setLevel(0)
    const rec = startRecording({ maxMs: maxSeconds * 1000, onStart: () => setStep({ kind: 'listening' }), onLevel: setLevel })
    recording.current = rec
    void run(async (signal) => {
      const blob = await rec.done
      if (signal.aborted) return
      setStep({ kind: 'busy' })
      const audio = await toBase64(blob)
      const answer = await api.postAsk({ audio, audio_type: blob.type, session_id: getSessionId() }, { signal })
      if (signal.aborted) return
      track('voice')
      if (answer.emergency) setStep({ kind: 'danger', answer })
      else await proceed(answer, home, signal)
    })
  }

  // Start listening on open; stop everything on close.
  const listenRef = useRef(listen)
  useEffect(() => {
    listenRef.current = listen
  })
  useEffect(() => {
    if (!open) return
    listenRef.current()
    return () => {
      recording.current?.cancel()
      abort.current?.abort()
      setStep({ kind: 'starting' })
    }
  }, [open])

  const heard = step.kind === 'home' || step.kind === 'danger' ? step.answer.heard : 'heard' in step ? step.heard : undefined

  return (
    <Dialog open={open} onClose={onClose} title="Control SafePath by voice">
      <div className="space-y-4">
        {step.kind === 'danger' && (
          <div role="alert" className="space-y-2 rounded-xl border-2 border-danger p-3">
            <p className="text-[15px] font-semibold text-fg">If you’re in danger now, call 911.</p>
            <div className="flex flex-wrap gap-2">
              <a href="tel:911" className={btnPrimary}>
                Call 911
              </a>
              {step.answer.intent === 'walk' && (
                <button
                  type="button"
                  className={btnText}
                  onClick={() => void run((signal) => proceed(step.answer, home, signal))}
                >
                  Show the walk
                </button>
              )}
            </div>
          </div>
        )}
        {heard && (
          <p className="text-[15px] text-fg">
            <span className="text-muted">You said: </span>“{heard}”
          </p>
        )}

        {(step.kind === 'starting' || step.kind === 'listening' || step.kind === 'busy') && (
          <div className="flex flex-col items-center gap-3 py-2" role="status" aria-live="polite">
            {/* The ring grows with the voice, up to the box's edge. */}
            <span className="relative inline-flex h-24 w-24 items-center justify-center">
              <span
                aria-hidden="true"
                className="absolute inset-2 rounded-full bg-accent-soft transition-transform duration-100"
                style={{ transform: `scale(${step.kind === 'listening' ? 1 + Math.min(level * 4, 0.2) : 1})` }}
              />
              <span
                className={`relative inline-flex h-14 w-14 items-center justify-center rounded-full ${
                  step.kind === 'listening' ? 'bg-accent text-accent-fg' : 'bg-surface-2 text-muted'
                }`}
              >
                <Icon name="mic" size={26} />
              </span>
            </span>
            <p className="text-[15px] font-medium text-fg">
              {step.kind === 'starting'
                ? 'Starting the microphone…'
                : step.kind === 'listening'
                  ? 'Listening…'
                  : 'Understanding…'}
            </p>
            {step.kind !== 'busy' && <p className="text-center text-sm text-muted">For example: {EXAMPLE}</p>}
          </div>
        )}

        {step.kind === 'message' && (
          <p role="status" className="text-[15px] text-muted">
            {step.message}
          </p>
        )}

        {step.kind === 'home' && (
          <div className="space-y-3">
            <p className="text-[15px] font-medium text-fg">Where’s home?</p>
            <HomeForm
              onSave={(h) => {
                onHome(h)
                void run((signal) => proceed(step.answer, h, signal))
              }}
              center={center}
              bounds={bounds}
              // Only a walk from home can start where you are now; one to home would end there too.
              offerHere={step.answer.origin?.kind === 'home'}
            />
          </div>
        )}

        <p className="text-[13px] text-muted">
          Your recording goes to Google Gemini to understand your SafePath request; SafePath doesn’t keep it. In an emergency,
          call 911.{' '}
          <a href="/privacy.html" target="_blank" rel="noopener" className="underline">
            Privacy
          </a>
        </p>
        <div className="flex items-center justify-end gap-2">
          <button type="button" className={btnText} onClick={onClose}>
            Cancel
          </button>
          {step.kind === 'listening' && (
            <button type="button" className={btnPrimary} onClick={() => recording.current?.stop()}>
              Done
            </button>
          )}
          {(step.kind === 'message' || step.kind === 'danger') && (
            <button type="button" className={step.kind === 'danger' ? btnSecondary : btnPrimary} onClick={listen}>
              <Icon name="mic" size={18} />
              Try again
            </button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
