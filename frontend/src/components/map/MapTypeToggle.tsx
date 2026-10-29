import type { MapType } from '../../lib/mapType'
import { Icon } from '../ui/Icon'

/** One-tap switch between the normal map and satellite imagery (with street names). */
export function MapTypeToggle({ value, onChange }: { value: MapType; onChange: (v: MapType) => void }) {
  const on = value === 'satellite'
  return (
    <button
      type="button"
      aria-pressed={on}
      title={on ? 'Back to the normal map' : 'Satellite view'}
      onClick={() => onChange(on ? 'roadmap' : 'satellite')}
      className={`pointer-events-auto inline-flex h-11 items-center gap-2 rounded-full px-4 text-[14px] font-medium shadow-float transition-colors duration-150 ${
        on ? 'bg-accent text-accent-fg hover:bg-accent-strong' : 'bg-surface text-fg hover:bg-surface-2'
      }`}
    >
      <Icon name="globe" size={18} />
      Satellite
    </button>
  )
}
