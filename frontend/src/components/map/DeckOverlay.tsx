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

  // One overlay per instance. Attaching/detaching waits a tick so StrictMode's double mount can't tear down a
  // half-added overlay (deck.gl crashes if Google still draws it). pickingRadius: a tap within 10 px hits thin lines.
  // deck.gl makes each canvas it sets up a Tab stop with no focus ring; onLoad takes it back out of the Tab order.
  const [overlay] = useState(() => {
    let canvas: HTMLCanvasElement | OffscreenCanvas | null = null
    return new GoogleMapsOverlay({
      interleaved: true,
      pickingRadius: 10,
      onDeviceInitialized: (device) => {
        canvas = device.getDefaultCanvasContext().canvas
      },
      onLoad: () => {
        if (canvas instanceof HTMLCanvasElement) canvas.tabIndex = -1
      },
    })
  })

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
    if (!map) return
    // deck.gl picks a vector (interleaved) or raster overlay only when attached, and satellite
    // imagery can switch how Google renders the map, so wait until the rendering type is known and
    // re-attach whenever it changes.
    let attachedAs: string | null = null
    const attach = () => {
      const type = map.getRenderingType()
      if (type === google.maps.RenderingType.UNINITIALIZED || type === attachedAs) return
      if (attachedAs !== null) overlay.setMap(null)
      overlay.setMap(map)
      attachedAs = type
    }
    attach()
    const listener = map.addListener('renderingtype_changed', attach)
    return () => {
      listener.remove()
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
