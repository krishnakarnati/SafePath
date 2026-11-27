import type { ReactNode } from 'react'
import type { TripStop } from '../../lib/places'
import { PanelCard } from '../layout/PanelCard'
import { iconButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'

interface TripSummaryProps {
  stops: TripStop[]
  onBack: () => void
  onSwap: () => void
  onAsk?: () => void
  /** Opens the search screen on this stop's field. */
  onEdit: (id: string) => void
  /** Under the places, across the card: Walk / Cycle, when to leave and Preferences. */
  footer?: ReactNode
}

/** Phone, over the map with the routes: just where the trip starts and ends. Tapping a place changes the trip. */
export function TripSummary({ stops, onBack, onSwap, onAsk, onEdit, footer }: TripSummaryProps) {
  const start = stops[0]
  const end = stops[stops.length - 1]
  const between = stops.length - 2
  const startLabel = start.place?.label ?? 'Choose start'
  const endLabel = end.place?.label ?? 'Where to?'
  return (
    <PanelCard>
      <div className="flex items-center gap-1 px-1.5 py-1.5">
        <button type="button" className={iconButton} onClick={onBack} aria-label="Back to search">
          <Icon name="back" size={20} />
        </button>
        <div className="min-w-0 flex-1">
          <Place
            icon={<span className="h-3 w-3 rounded-full border-[2.5px] border-fg" />}
            text={startLabel}
            empty={!start.place}
            label={`Start: ${startLabel}`}
            onClick={() => onEdit(start.id)}
            divider
          />
          {between > 0 && (
            <Place
              icon={<span className="h-1.5 w-1.5 rounded-full bg-muted" />}
              text={between === 1 ? '1 stop' : `${between} stops`}
              label={between === 1 ? '1 stop' : `${between} stops`}
              onClick={() => onEdit(stops[1].id)}
              divider
            />
          )}
          <Place
            icon={<Icon name="pin" size={17} className="text-accent" />}
            text={endLabel}
            empty={!end.place}
            label={`Destination: ${endLabel}`}
            onClick={() => onEdit(end.id)}
          />
        </div>
        <button type="button" className={iconButton} onClick={onSwap} aria-label="Reverse trip" title="Reverse trip">
          <Icon name="swap" size={20} />
        </button>
        {onAsk && (
          <button
            type="button"
            className={iconButton}
            onClick={onAsk}
            aria-label="Control SafePath by voice"
            title="Control SafePath by voice"
          >
            <Icon name="mic" size={20} />
          </button>
        )}
      </div>
      {footer && <div className="border-t border-line px-3 py-2">{footer}</div>}
    </PanelCard>
  )
}

function Place({
  icon,
  text,
  empty = false,
  label,
  onClick,
  divider = false,
}: {
  icon: ReactNode
  text: string
  empty?: boolean
  label: string
  onClick: () => void
  divider?: boolean
}) {
  return (
    <button
      type="button"
      className="relative flex min-h-11 w-full items-center gap-3 rounded-lg pr-1 text-left focus-visible:-outline-offset-2"
      onClick={onClick}
      aria-label={label}
    >
      {/* The dotted line from one place to the next runs down from under this icon. */}
      <span className="flex w-5 shrink-0 items-center justify-center" aria-hidden="true">
        {icon}
      </span>
      {divider && (
        <span
          aria-hidden="true"
          className="absolute top-[calc(50%+9px)] left-[9px] h-[calc(100%-18px)] border-l-2 border-dotted border-muted/60"
        />
      )}
      <span
        className={`min-w-0 flex-1 truncate py-2.5 text-[15px] ${empty ? 'text-muted' : 'text-fg'} ${
          divider ? 'border-b border-line' : ''
        }`}
      >
        {text}
      </span>
    </button>
  )
}
