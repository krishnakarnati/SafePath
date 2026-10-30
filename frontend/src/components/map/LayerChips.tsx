import { helpIconUrl } from '../../lib/helpIcons'
import { LIGHT_DENSITY_COLORS, LIT_AREA_COLOR, POLE_COLOR, lightingMix, rgbaCss } from './layers'

const chipCls =
  'pointer-events-auto inline-flex h-7 items-center gap-1.5 rounded-full bg-surface/95 px-2.5 text-[12px] text-fg shadow-panel backdrop-blur'

/** Tiny key chips, only while a layer is on. Streetlight keys follow what is drawn at this zoom. */
export function LayerChips({
  lighting,
  heatmap,
  zoom,
  businesses,
  help,
  theme,
}: {
  lighting: boolean
  heatmap: boolean
  zoom: number
  businesses: boolean
  help: boolean
  theme: 'light' | 'dark'
}) {
  if (!lighting && !businesses && !help) return null
  // Legend stops are drawn fully opaque so the ramp stays readable on the chip.
  const ramp = LIGHT_DENSITY_COLORS[theme].map((c) => rgbaCss([c[0], c[1], c[2], 255])).join(', ')
  const lit = LIT_AREA_COLOR[theme]
  const { heat, street } = lightingMix(zoom, heatmap)
  return (
    <div className="flex flex-wrap gap-1.5">
      {lighting && heat > 0 && (
        <span className={chipCls}>
          Streetlights: few
          <span
            aria-hidden="true"
            className="h-2 w-10 rounded-full"
            style={{ background: `linear-gradient(to right, ${ramp})` }}
          />
          many
        </span>
      )}
      {lighting && street > 0 && (
        <span className={chipCls}>
          <span
            aria-hidden="true"
            className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full"
            style={{ background: rgbaCss([lit[0], lit[1], lit[2], 150]) }}
          >
            <span className="h-1 w-1 rounded-full" style={{ background: rgbaCss(POLE_COLOR[theme]) }} />
          </span>
          Streetlight · lit area
        </span>
      )}
      {businesses && (
        <span className={chipCls}>
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-[#7c5cff] ring-1 ring-white" /> Open
          <span aria-hidden="true" className="ml-1 h-2 w-2 rounded-full bg-slate-400/60" /> Closed
        </span>
      )}
      {help && (
        <span className={chipCls}>
          <img alt="" src={helpIconUrl('police')} className="h-3.5 w-3.5" /> Police
          <img alt="" src={helpIconUrl('hospital')} className="ml-1 h-3.5 w-3.5" /> Hospital
        </span>
      )}
    </div>
  )
}
