/**
 * Spoken requests: one short recording from the microphone, stopped by a pause after speech, a time
 * limit or the person. It stays in memory and is only sent with the request.
 */

// The first type this browser records: Chrome and Firefox take WebM/Opus, Safari MP4/AAC.
const TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']

export function voiceAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof MediaRecorder !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  )
}

/** Says when to stop: once `pauseMs` of quiet follows speech. Levels are RMS, 0–1. */
export function pauseDetector(pauseMs: number, threshold = 0.02) {
  let lastSpeech: number | null = null
  return (level: number, now: number): boolean => {
    if (level >= threshold) lastSpeech = now
    return lastSpeech !== null && now - lastSpeech >= pauseMs
  }
}

export interface Recording {
  /** The recording once it stops. Rejects if the microphone can't be used, or with an AbortError after `cancel()`. */
  done: Promise<Blob>
  stop: () => void
  cancel: () => void
}

const aborted = () => new DOMException('Recording cancelled', 'AbortError')

export function startRecording({
  maxMs,
  pauseMs = 1500,
  onStart,
  onLevel,
}: {
  maxMs: number
  pauseMs?: number
  /** Recording has begun (after any permission prompt). */
  onStart?: () => void
  onLevel?: (level: number) => void
}): Recording {
  let cancelled = false
  let stopEarly = false
  let finish = () => {
    stopEarly = true
  }
  const done = new Promise<Blob>((resolve, reject) => {
    navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          reject(aborted())
          return
        }
        let timer: number | undefined
        let context: AudioContext | undefined
        // Turns the microphone off, however the recording ends.
        const release = () => {
          window.clearInterval(timer)
          stream.getTracks().forEach((t) => t.stop())
          void context?.close().catch(() => {})
        }
        try {
          const type = TYPES.find((t) => MediaRecorder.isTypeSupported(t))
          const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined)
          const chunks: Blob[] = []
          context = new AudioContext()
          const analyser = context.createAnalyser()
          analyser.fftSize = 1024
          context.createMediaStreamSource(stream).connect(analyser)
          const samples = new Float32Array(analyser.fftSize)
          const paused = pauseDetector(pauseMs)
          const started = performance.now()
          timer = window.setInterval(() => {
            analyser.getFloatTimeDomainData(samples)
            const level = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length)
            onLevel?.(level)
            const now = performance.now()
            if (paused(level, now) || now - started >= maxMs) finish()
          }, 100)
          recorder.ondataavailable = (e) => {
            if (e.data.size) chunks.push(e.data)
          }
          recorder.onstop = () => {
            release()
            if (cancelled) reject(aborted())
            else resolve(new Blob(chunks, { type: recorder.mimeType || type || 'audio/webm' }))
          }
          void context.resume().catch(() => {})
          recorder.start()
          finish = () => {
            if (recorder.state !== 'inactive') recorder.stop()
          }
        } catch (err) {
          // The microphone was granted but recording couldn't start: don't leave it on.
          release()
          finish = () => {}
          reject(err)
          return
        }
        onStart?.()
        if (stopEarly) finish()
      }, reject)
  })
  return {
    done,
    stop: () => finish(),
    cancel: () => {
      cancelled = true
      finish()
    },
  }
}

/** Base64 of a recording, for the JSON request. */
export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
