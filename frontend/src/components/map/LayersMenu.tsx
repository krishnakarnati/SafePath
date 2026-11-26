import type { MapType } from '../../lib/mapType'
import { mapButton } from '../ui/buttons'
import { Icon, type IconName } from '../ui/Icon'
import { Popover } from '../ui/Popover'

export interface LayerVisibility {
  lighting: boolean
  businesses: boolean
  help: boolean
}

const ITEMS: { key: keyof LayerVisibility; label: string; hint: string; icon: IconName }[] = [
  { key: 'lighting', label: 'Streetlights', hint: 'Mapped light poles and the area they light', icon: 'bulb' },
  { key: 'businesses', label: 'Open businesses', hint: 'Shops, cafés and restaurants', icon: 'store' },
  { key: 'help', label: 'Police & hospitals', hint: 'Police stations and hospitals', icon: 'medical' },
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
  hint?: string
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
        {hint && <span className="block text-[13px] text-muted">{hint}</span>}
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

/** Phone: a layer as an icon with its name under it, side by side with the others; accented while it's on. */
function SwitchTile({
  label,
  icon,
  on,
  onToggle,
  loading,
}: {
  label: string
  icon: IconName
  on: boolean
  onToggle: () => void
  loading?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      aria-busy={loading || undefined}
      onClick={onToggle}
      className="flex flex-col items-center gap-1 rounded-xl pt-1.5 pb-1 transition-colors duration-150 hover:bg-surface-2"
    >
      <span
        aria-hidden="true"
        className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors duration-150 ${
          on ? 'bg-accent-soft text-accent-strong ring-2 ring-accent' : 'bg-surface-2 text-muted'
        }`}
      >
        <Icon name={icon} size={22} className={loading ? 'animate-pulse' : undefined} />
      </span>
      <span className={`text-center text-[12px] leading-tight ${on ? 'font-semibold text-accent-strong' : 'text-fg'}`}>
        {label}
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
  compact = false,
  open,
  onOpenChange,
}: {
  value: LayerVisibility
  onChange: (v: LayerVisibility) => void
  heatmap: boolean
  onHeatmapChange: (on: boolean) => void
  mapType?: MapType
  /** With it, a Satellite switch too (a phone, which has no Satellite button). */
  onMapTypeChange?: (v: MapType) => void
  placement: 'top-start' | 'top-end' | 'bottom-end'
  loading?: Partial<Record<keyof LayerVisibility, boolean>>
  /** Phone: the layers as a row of icons with their names, no descriptions, so the panel covers little of the map. */
  compact?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const satellite = onMapTypeChange !== undefined && mapType === 'satellite'
  // Accented while something in it is on, satellite too while its switch is in here. On the icon: the button's own
  // text colour would win over it.
  const accent = value.lighting || value.businesses || value.help || satellite
  return (
    <Popover
      label="Map layers"
      placement={placement}
      className={compact ? 'w-max' : 'w-72'}
      open={open}
      onOpenChange={onOpenChange}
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
      {() =>
        compact ? (
          <div>
            <p className="px-2 pt-1 pb-1.5 text-[13px] font-medium text-muted">Map layers</p>
            {/* 68px each: room for "Streetlights" on one line, and for four of them on a 320px screen. */}
            <div className="grid auto-cols-[4.25rem] grid-flow-col gap-0.5">
              {onMapTypeChange && (
                <SwitchTile
                  label="Satellite"
                  icon="globe"
                  on={satellite}
                  onToggle={() => onMapTypeChange(satellite ? 'roadmap' : 'satellite')}
                />
              )}
              {ITEMS.map((it) => (
                <SwitchTile
                  key={it.key}
                  label={it.label}
                  icon={it.icon}
                  on={value[it.key]}
                  onToggle={() => onChange({ ...value, [it.key]: !value[it.key] })}
                  loading={loading?.[it.key]}
                />
              ))}
            </div>
            {value.lighting && (
              <div className="mt-1 border-t border-line pt-1">
                <SwitchRow label="Heatmap" on={heatmap} onToggle={() => onHeatmapChange(!heatmap)} />
              </div>
            )}
          </div>
        ) : (
          <div>
            <p className="px-3 pt-2 pb-1 text-[13px] font-medium text-muted">Map layers</p>
            {/* First, so it shows without scrolling on a small phone, where the panel can be too short. */}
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
        )
      }
    </Popover>
  )
}
