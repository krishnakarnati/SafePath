import type { MapType } from '../../lib/mapType'
import { mapButton } from '../ui/buttons'
import { Icon } from '../ui/Icon'
import { Popover } from '../ui/Popover'

export interface LayerVisibility {
  lighting: boolean
  businesses: boolean
  help: boolean
}

const ITEMS: { key: keyof LayerVisibility; label: string; hint: string }[] = [
  { key: 'lighting', label: 'Streetlights', hint: 'Mapped light poles and the area they light' },
  { key: 'businesses', label: 'Open businesses', hint: 'Shops, cafés and restaurants' },
  { key: 'help', label: 'Police & hospitals', hint: 'Police stations and hospitals' },
]

function SwitchRow({
  label,
  hint,
  on,
  onToggle,
  loading,
  nested,
}: {
  label: string
  hint: string
  on: boolean
  onToggle: () => void
  loading?: boolean
  nested?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      onClick={onToggle}
      className={`flex min-h-12 w-full items-center gap-3 rounded-xl py-1.5 pr-3 text-left hover:bg-surface-2 ${nested ? 'pl-7' : 'pl-3'}`}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] text-fg">
          {label}
          {loading && <span className="ml-2 text-[12px] text-muted">Loading…</span>}
        </span>
        <span className="block text-[13px] text-muted">{hint}</span>
      </span>
      <span
        aria-hidden="true"
        className={`relative h-6 w-10 shrink-0 rounded-full transition-colors duration-150 ${on ? 'bg-accent' : 'bg-line'}`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-150 ${on ? 'translate-x-[18px]' : 'translate-x-0.5'}`}
        />
      </span>
    </button>
  )
}

/** "Layers" button with a small popover of switches; the heatmap style shows while streetlights are on. */
export function LayersMenu({
  value,
  onChange,
  heatmap,
  onHeatmapChange,
  mapType,
  onMapTypeChange,
  placement,
  loading,
}: {
  value: LayerVisibility
  onChange: (v: LayerVisibility) => void
  heatmap: boolean
  onHeatmapChange: (on: boolean) => void
  mapType?: MapType
  /** With it, a Satellite switch too, for when there's no room for the Satellite button (a small phone). */
  onMapTypeChange?: (v: MapType) => void
  placement: 'top-start' | 'top-end' | 'bottom-end'
  loading?: Partial<Record<keyof LayerVisibility, boolean>>
}) {
  const satellite = onMapTypeChange !== undefined && mapType === 'satellite'
  // Accented while something in it is on, satellite too while its switch is in here. On the icon: the button's own
  // text colour would win over it.
  const accent = value.lighting || value.businesses || value.help || satellite
  return (
    <Popover
      label="Map layers"
      placement={placement}
      className="w-72"
      trigger={({ open, toggle, controls }) => (
        <button
          type="button"
          className={mapButton}
          onClick={toggle}
          aria-label="Layers"
          title="Layers"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={controls}
        >
          <Icon name="layers" size={20} className={accent ? 'text-accent-strong' : undefined} />
        </button>
      )}
    >
      {() => (
        <div>
          <p className="px-3 pt-2 pb-1 text-[13px] font-medium text-muted">Map layers</p>
          {/* First, so it shows without scrolling: it's only here on a small phone, where the panel can be too short. */}
          {onMapTypeChange && (
            <SwitchRow
              label="Satellite"
              hint="Imagery with street names"
              on={satellite}
              onToggle={() => onMapTypeChange(satellite ? 'roadmap' : 'satellite')}
            />
          )}
          {ITEMS.map((it) => (
            <div key={it.key}>
              <SwitchRow
                label={it.label}
                hint={it.hint}
                on={value[it.key]}
                onToggle={() => onChange({ ...value, [it.key]: !value[it.key] })}
                loading={loading?.[it.key]}
              />
              {it.key === 'lighting' && value.lighting && (
                <SwitchRow
                  label="Heatmap"
                  hint="Shows where streetlights are concentrated"
                  on={heatmap}
                  onToggle={() => onHeatmapChange(!heatmap)}
                  nested
                />
              )}
            </div>
          ))}
        </div>
      )}
    </Popover>
  )
}
