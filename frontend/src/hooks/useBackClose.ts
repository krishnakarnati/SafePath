import { useEffect, useEffectEvent, useState } from 'react'

const KEY = 'safepathLayer'

/** Open layers, bottom first. */
const layers: { close: () => void }[] = []
/** Our own history.go() is on its way: history waits for it, and its popstate closes nothing. */
let moving = false
let scheduled = false
let listening = false

/** The layer entry the browser is on: entry n has the state { safepathLayer: n }, any other entry counts as 0. */
function depth(): number {
  const state: unknown = window.history.state
  return state && typeof state === 'object' && KEY in state ? Number(state[KEY]) : 0
}

/** Gives each open layer one entry above the page's own: pushes the missing ones, or goes back over spare ones. */
function sync() {
  scheduled = false
  if (moving) return
  const current = depth()
  if (current > layers.length) {
    moving = true
    window.history.go(layers.length - current)
  } else {
    for (let n = current + 1; n <= layers.length; n++) window.history.pushState({ [KEY]: n }, '')
  }
}

function onPopState() {
  if (moving) {
    moving = false
  } else {
    // Back closes the layers above the entry the browser went to: the top one, or more from the back button's list.
    const current = depth()
    while (layers.length > current) layers.pop()!.close()
  }
  schedule()
}

// After the current task: a layer that closes as another opens hands its entry over, and a link's own navigation goes first.
function schedule() {
  if (!listening) {
    listening = true
    window.addEventListener('popstate', onPopState)
    // A reload keeps the entry's state, but the entries below it belong to the page before: count from here.
    if (depth()) window.history.replaceState(null, '')
  }
  if (scheduled) return
  scheduled = true
  window.setTimeout(sync)
}

// A reload (or a phone bringing back a tab it put away) lands on a layer entry with nothing open: go back to the
// page's own entry, so the first Back leaves.
if (typeof window !== 'undefined' && depth() > 0) {
  listening = true
  window.addEventListener('popstate', onPopState)
  moving = true
  window.history.go(-depth())
}

/**
 * While `open`, Back (the browser's, or the phone's back button or gesture) calls `onClose` instead of leaving SafePath.
 * Each open layer (panel, popover, dialog) holds a history entry with the same URL, and Back closes the top one; a layer
 * closed any other way hands its entry back. With nothing open, Back leaves as usual. A native shell's back button
 * only has to go back in the web view's history.
 */
export function useBackClose(open: boolean, onClose: () => void) {
  const close = useEffectEvent(onClose)
  // Counts Backs that closed this layer, so one that stays open (a dialog that must finish first) takes a new entry.
  const [backs, setBacks] = useState(0)
  useEffect(() => {
    if (!open) return
    const layer = {
      close: () => {
        setBacks((n) => n + 1)
        close()
      },
    }
    layers.push(layer)
    schedule()
    return () => {
      // Back may have taken it off already.
      const index = layers.indexOf(layer)
      if (index >= 0) layers.splice(index, 1)
      schedule()
    }
  }, [open, backs])
}
