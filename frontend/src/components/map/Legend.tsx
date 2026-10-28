import { SCORE_GRADIENT_CSS } from '../../lib/colors'
import { LIT_AREA_COLOR, POLE_COLOR, rgbaCss } from './layers'

interface LegendProps {
  theme: 'light' | 'dark'
  showRoute: boolean
  showLighting: boolean
  showBusinesses: boolean
}

export function Legend({ theme, showRoute, showLighting, showBusinesses }: LegendProps) {
  if (!showRoute && !showLighting && !showBusinesses) return null
  return (
    <div className="pointer-events-auto w-52 rounded-xl border border-line bg-surface/95 p-3 text-xs text-fg shadow-panel backdrop-blur">
      {showRoute && (
        <div>
          <p className="mb-1.5 font-semibold">Selected route comfort</p>
          <div className="h-2 rounded-full ring-1 ring-black/20" style={{ background: SCORE_GRADIENT_CSS }} />
          <div className="mt-1 flex justify-between text-muted">
            <span>Less</span>
            <span>Mixed</span>
            <span>More</span>
          </div>
          <div className="mt-2 flex items-center gap-2 text-muted">
            <span className="inline-block h-1.5 w-6 rounded-full bg-slate-500/60" />
            Other options (tap to select)
          </div>
        </div>
      )}
      {(showLighting || showBusinesses) && (
        <div className={showRoute ? 'mt-3 space-y-1.5 border-t border-line pt-2' : 'space-y-1.5'}>
          {showLighting && (
            <div className="flex items-center gap-2">
              <span className="inline-flex w-6 justify-center">
                {/* Lit circles are drawn semi-transparent; the swatch uses a stronger alpha to be legible. */}
                <span
                  className="relative inline-flex h-4 w-4 items-center justify-center rounded-full"
                  style={{ background: rgbaCss([...LIT_AREA_COLOR[theme].slice(0, 3), 140] as [number, number, number, number]) }}
                >
                  <span className="h-1 w-1 rounded-full" style={{ background: rgbaCss(POLE_COLOR[theme]) }} />
                </span>
              </span>
              Streetlight (lit area)
            </div>
          )}
          {showBusinesses && (
            <div className="flex items-center gap-2">
              <span className="inline-flex w-6 items-center justify-center gap-1">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#7c5cff] ring-1 ring-white" />
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-slate-500/50" />
              </span>
              Open · closed or unknown
            </div>
          )}
        </div>
      )}
    </div>
  )
}
