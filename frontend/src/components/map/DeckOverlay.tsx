import type { LayersList, PickingInfo } from '@deck.gl/core'
import { GoogleMapsOverlay } from '@deck.gl/google-maps'
import { useMap } from '@vis.gl/react-google-maps'
import { useEffect, useRef, useState } from 'react'

interface DeckOverlayProps {
  layers: LayersList
  /** Called whenever a click hit a pickable deck.gl object (used to suppress map-click actions). */
  onObjectClick?: () => void
}

/**
 * Renders deck.gl layers interleaved with the Google vector map through GoogleMapsOverlay.
 * Pickable layers get their own `onClick`; this component also switches the map cursor on hover.
 */
export function DeckOverlay({ layers, onObjectClick }: DeckOverlayProps) {
  const map = useMap()
  const onObjectClickRef = useRef(onObjectClick)
  const hoveringRef = useRef(false)
  const mountedRef = useRef(false)
  const pendingDetach = useRef<number | null>(null)
  const mapRef = useRef<google.maps.Map | null>(null)

  // One overlay per component instance (the pattern recommended by vis.gl). Attaching/detaching is
  // deferred a tick so React StrictMode's mount → unmount → mount does not tear down a half-added
  // overlay (Google may still call draw() on it, which crashes deck.gl).
  const [overlay] = useState(() => new GoogleMapsOverlay({ interleaved: true }))

  // Click/hover handlers read the latest callback and map through refs.
  useEffect(() => {
    onObjectClickRef.current = onObjectClick
  }, [onObjectClick])

  useEffect(() => {
    overlay.setProps({
      onClick: (info: PickingInfo) => {
        if (info.picked) onObjectClickRef.current?.()
      },
      onHover: (info: PickingInfo) => {
        const hovering = Boolean(info.picked)
        if (hovering !== hoveringRef.current) {
          hoveringRef.current = hovering
          mapRef.current?.setOptions({ draggableCursor: hovering ? 'pointer' : null })
        }
      },
    })
  }, [overlay])

  useEffect(() => {
    if (pendingDetach.current !== null) {
      window.clearTimeout(pendingDetach.current)
      pendingDetach.current = null
    }
    mapRef.current = map
    if (map) overlay.setMap(map)
    return () => {
      pendingDetach.current = window.setTimeout(() => {
        pendingDetach.current = null
        overlay.setMap(null)
      }, 0)
    }
  }, [overlay, map])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      window.setTimeout(() => {
        if (!mountedRef.current) overlay.finalize()
      }, 50)
    }
  }, [overlay])

  useEffect(() => {
    overlay.setProps({ layers })
  }, [overlay, layers])

  return null
}
