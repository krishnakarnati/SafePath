import { Icon, type IconName } from '../ui/Icon'

export interface LayerVisibility {
  lighting: boolean
  businesses: boolean
}

interface LayerTogglesProps {
  value: LayerVisibility
  onChange: (next: LayerVisibility) => void
  loading?: Partial<Record<keyof LayerVisibility, boolean>>
}

const ITEMS: { key: keyof LayerVisibility; label: string; icon: IconName }[] = [
  { key: 'lighting', label: 'Lighting', icon: 'bulb' },
  { key: 'businesses', label: 'Businesses', icon: 'store' },
]

export function LayerToggles({ value, onChange, loading }: LayerTogglesProps) {
  return (
    <div
      className="pointer-events-auto flex gap-1 rounded-full border border-line bg-surface/95 p-1 shadow-panel backdrop-blur"
      role="group"
      aria-label="Map layers"
    >
      {ITEMS.map((item) => {
        const on = value[item.key]
        return (
          <button
            key={item.key}
            type="button"
            aria-pressed={on}
            onClick={() => onChange({ ...value, [item.key]: !on })}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
              on ? 'bg-accent text-accent-fg' : 'text-muted hover:bg-surface-2 hover:text-fg'
            }`}
          >
            <Icon name={item.icon} size={15} />
            {item.label}
            {loading?.[item.key] && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" aria-label="loading" />}
          </button>
        )
      })}
    </div>
  )
}
