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

/** "Layers" button with a small popover of switches. */
export function LayersMenu({
  value,
  onChange,
  placement,
  loading,
}: {
  value: LayerVisibility
  onChange: (v: LayerVisibility) => void
  placement: 'top-start' | 'bottom-end'
  loading?: Partial<Record<keyof LayerVisibility, boolean>>
}) {
  return (
    <Popover
      label="Map layers"
      placement={placement}
      className="w-72"
      trigger={({ open, toggle, controls }) => (
        <button
          type="button"
          className={`${mapButton} ${value.lighting || value.businesses || value.help ? 'text-accent-strong' : ''}`}
          onClick={toggle}
          aria-label="Layers"
          title="Layers"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={controls}
        >
          <Icon name="layers" size={20} />
        </button>
      )}
    >
      {() => (
        <div>
          <p className="px-3 pt-2 pb-1 text-[13px] font-medium text-muted">Map layers</p>
          {ITEMS.map((it) => {
            const on = value[it.key]
            return (
              <button
                key={it.key}
                type="button"
                role="switch"
                aria-label={it.label}
                aria-checked={on}
                onClick={() => onChange({ ...value, [it.key]: !on })}
                className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-1.5 text-left hover:bg-surface-2"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] text-fg">
                    {it.label}
                    {loading?.[it.key] && <span className="ml-2 text-[12px] text-muted">Loading…</span>}
                  </span>
                  <span className="block text-[13px] text-muted">{it.hint}</span>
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
          })}
        </div>
      )}
    </Popover>
  )
}
