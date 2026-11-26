import { useMapsLibrary } from '@vis.gl/react-google-maps'
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { Bounds, LatLng } from '../../api/types'
import { useBackClose } from '../../hooks/useBackClose'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { SEARCH_BIAS_RADIUS_M, type PlaceValue } from '../../lib/places'
import { onViewportChange, visibleViewport } from '../../lib/sheet'
import { input } from '../ui/buttons'
import { Icon } from '../ui/Icon'

interface PlaceSearchProps {
  label: string
  placeholder: string
  value: PlaceValue | null
  onChange: (v: PlaceValue | null) => void
  biasCenter: LatLng
  bounds: Bounds | null
  /** Overrides the default input styling (e.g. the borderless search pill). */
  inputClassName?: string
  focusRequested?: boolean
  onFocus?: () => void
  onBlur?: () => void
  /** Suggestions show in this element, as part of the page (the phone's search screen), instead of floating over it. */
  listIn?: HTMLElement | null
  /** Whether suggestions or a search message are showing, so a page around them can make room. */
  onListShown?: (shown: boolean) => void
}

interface Suggestion {
  id: string
  main: string
  secondary: string
  prediction: google.maps.places.PlacePrediction
}

/**
 * Address/place search using Places API (New): AutocompleteSuggestion + Place.fetchFields.
 * Results are restricted to the Waterloo Region service area (from /config `bounds`; a circle bias
 * around the centre until config loads) and held only in component state.
 */
export function PlaceSearch({
  label,
  placeholder,
  value,
  onChange,
  biasCenter,
  bounds,
  inputClassName = input,
  focusRequested,
  onFocus,
  onBlur,
  listIn,
  onListShown,
}: PlaceSearchProps) {
  const places = useMapsLibrary('places')
  const listId = useId()
  const inputId = useId()
  const [text, setText] = useState(value?.label ?? '')
  const [dirty, setDirty] = useState(false)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [error, setError] = useState<string | null>(null)
  // Bumped to search again once the connection is back.
  const [retry, setRetry] = useState(0)
  const tokenRef = useRef<google.maps.places.AutocompleteSessionToken | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null)
  const selection = useRef(0)
  const pendingSelection = useRef<number | null>(null)
  const [listPosition, setListPosition] = useState<CSSProperties>({ left: 8, top: 0, width: 280, maxHeight: 320 })
  const query = useDebouncedValue(text, 250)

  // Reflect external changes (preset, map click, swap) in the box (adjust state during render).
  const [prevValue, setPrevValue] = useState(value)
  if (value !== prevValue) {
    setPrevValue(value)
    setText(value?.label ?? '')
    setDirty(false)
    setSuggestions([])
  }

  useLayoutEffect(() => {
    selection.current++
    pendingSelection.current = null
  }, [value])

  useEffect(
    () => () => {
      selection.current++
    },
    [],
  )

  // Focus on request (e.g. "Choose start") without the focusRequested attribute.
  useEffect(() => {
    if (focusRequested) inputRef.current?.focus()
  }, [focusRequested])

  const wantSuggestions = Boolean(places) && dirty && query.trim().length >= 2

  useEffect(() => {
    if (!places || !wantSuggestions) return
    let cancelled = false
    tokenRef.current ??= new places.AutocompleteSessionToken()
    places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
      input: query,
      sessionToken: tokenRef.current,
      ...(bounds ? { locationRestriction: bounds } : { locationBias: { center: biasCenter, radius: SEARCH_BIAS_RADIUS_M } }),
      origin: biasCenter,
      includedRegionCodes: ['ca'],
    })
      .then(({ suggestions: res }) => {
        if (cancelled) return
        setError(null)
        setSuggestions(
          res.flatMap((s) =>
            s.placePrediction
              ? [
                  {
                    id: s.placePrediction.placeId,
                    main: s.placePrediction.mainText?.text ?? s.placePrediction.text.text,
                    secondary: s.placePrediction.secondaryText?.text ?? '',
                    prediction: s.placePrediction,
                  },
                ]
              : [],
          ),
        )
        setActive(-1)
      })
      .catch(() => {
        if (!cancelled) setError('Search is unavailable right now.')
      })
    return () => {
      cancelled = true
    }
  }, [places, query, wantSuggestions, biasCenter, bounds, retry])

  // A search that failed (say, offline) runs again when the connection comes back.
  useEffect(() => {
    if (!error) return
    const again = () => setRetry((n) => n + 1)
    window.addEventListener('online', again)
    return () => window.removeEventListener('online', again)
  }, [error])

  async function choose(s: Suggestion) {
    const version = ++selection.current
    pendingSelection.current = version
    setOpen(false)
    setDirty(false)
    setText(s.main)
    try {
      const place = s.prediction.toPlace()
      const fields = place.fetchFields({ fields: ['location', 'displayName', 'formattedAddress'] })
      tokenRef.current = null // fetchFields consumes the session, even if this pick is cancelled
      await fields
      if (selection.current !== version) return
      if (!place.location) throw new Error('no location')
      onChange({ position: place.location.toJSON(), label: place.displayName ?? s.main, source: 'search' })
    } catch {
      if (selection.current === version) setError("Couldn't load that place. Try another result.")
    } finally {
      if (pendingSelection.current === version) pendingSelection.current = null
    }
  }

  // A message shows where the suggestions would, so it never stretches the field (the search pill is one line tall).
  const showList = open && wantSuggestions && suggestions.length > 0 && !error
  const floating = showList || error !== null
  const inline = listIn != null
  useBackClose(showList, () => setOpen(false))

  const shownChanged = useEffectEvent((shown: boolean) => onListShown?.(shown))
  useEffect(() => {
    shownChanged(floating)
  }, [floating])
  useEffect(() => () => shownChanged(false), [])

  // Render outside scrollable stop rows so suggestions are never clipped.
  useLayoutEffect(() => {
    if (!floating || inline) return
    setPortalTarget(inputRef.current?.closest('dialog') ?? null)
    const position = () => {
      const rect = inputRef.current?.getBoundingClientRect()
      if (!rect) return
      // Room is measured in the visible part of the window, so the list stays above an on-screen keyboard.
      const view = visibleViewport()
      const width = Math.min(Math.max(rect.width, 280), window.innerWidth - 16)
      const below = view.top + view.height - rect.bottom - 12
      const above = below < 180 && rect.top - view.top > below
      const maxHeight = Math.max(80, Math.min(320, above ? rect.top - view.top - 12 : below))
      setListPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        ...(above ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
        width,
        maxHeight,
      })
    }
    position()
    const stopWatching = onViewportChange(position)
    window.addEventListener('scroll', position, true)
    return () => {
      stopWatching()
      window.removeEventListener('scroll', position, true)
    }
  }, [floating, inline])

  return (
    <div className="relative">
      <label htmlFor={inputId} className="sr-only">
        {label}
      </label>
      <input
        id={inputId}
        type="text"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        // Place names aren't dictionary words: no red underlines, no autocorrect changing them as they're typed (iPhone),
        // and capitals where a name has them.
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="words"
        placeholder={places ? placeholder : 'Loading search…'}
        className={inputClassName}
        ref={inputRef}
        value={text}
        onChange={(e) => {
          selection.current++
          pendingSelection.current = null
          setText(e.target.value)
          setDirty(true)
          setOpen(true)
          setError(null)
          // Typing is a draft; only choosing a result or explicitly clearing
          // the text changes the committed walking location.
          if (e.target.value === '') onChange(null)
        }}
        onFocus={(e) => {
          e.currentTarget.select()
          setOpen(true)
          onFocus?.()
        }}
        onBlur={(e) => {
          setOpen(false)
          setDirty(false)
          if (pendingSelection.current === null) setText(value?.label ?? '')
          setError(null)
          if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest('[data-quick-picks]'))) onBlur?.()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            selection.current++
            pendingSelection.current = null
            setText(value?.label ?? '')
            setDirty(false)
            setOpen(false)
            setError(null)
            return
          }
          if (!showList) return
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActive((a) => Math.min(a + 1, suggestions.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((a) => Math.max(a - 1, 0))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            void choose(suggestions[Math.max(active, 0)])
          }
        }}
      />
      {showList &&
        createPortal(
          <div
            id={listId}
            role="listbox"
            aria-label={`${label} suggestions`}
            className={inline ? 'py-1' : 'fixed z-50 overflow-auto overscroll-contain rounded-2xl bg-surface py-2 shadow-float'}
            style={inline ? undefined : listPosition}
          >
            {suggestions.map((s, i) => (
              <div
                key={s.id}
                id={`${listId}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                className={`flex cursor-pointer px-4 py-2 ${inline ? 'min-h-14 items-center gap-3' : 'min-h-12 flex-col justify-center'} ${i === active ? 'bg-surface-2' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault()
                  void choose(s)
                }}
                onMouseEnter={() => setActive(i)}
              >
                {inline && (
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted">
                    <Icon name="pin" size={18} />
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block text-[15px] text-fg">{s.main}</span>
                  {s.secondary && <span className="block truncate text-[13px] text-muted">{s.secondary}</span>}
                </span>
              </div>
            ))}
            <div aria-hidden="true" className="px-4 pt-1 text-right text-[11px] text-muted">
              Search by Google
            </div>
          </div>,
          listIn ?? portalTarget ?? document.body,
        )}
      {error &&
        createPortal(
          <p
            role="status"
            className={
              inline
                ? 'px-4 py-3 text-[14px] text-danger'
                : 'fixed z-50 rounded-2xl bg-surface px-4 py-3 text-[13px] text-danger shadow-float'
            }
            style={inline ? undefined : listPosition}
          >
            {error}
          </p>,
          listIn ?? portalTarget ?? document.body,
        )}
    </div>
  )
}

/** Fallback when no Maps key is configured: quick picks and map clicks only. */
export function PlaceSearchUnavailable({
  label,
  value,
  className = input,
  placeholder = 'Search needs a Google Maps key',
}: {
  label: string
  value: PlaceValue | null
  className?: string
  placeholder?: string
}) {
  return (
    <div>
      <span className="sr-only">{label}</span>
      <div
        className={`${className} flex cursor-not-allowed items-center ${value ? 'text-fg' : 'text-muted'}`}
        aria-disabled="true"
      >
        <span className="truncate">{value?.label ?? placeholder}</span>
      </div>
    </div>
  )
}
