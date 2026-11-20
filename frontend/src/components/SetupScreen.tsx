import { env } from '../lib/env'
import { Logo } from './layout/Logo'
import { btnSecondary } from './ui/buttons'

const VARS: { name: string; required: boolean; note: string; value: string }[] = [
  {
    name: 'VITE_GOOGLE_MAPS_API_KEY',
    required: true,
    note: 'Google Maps JavaScript API key with Places API (New) enabled.',
    value: env.googleMapsApiKey ? 'set' : 'missing',
  },
  { name: 'VITE_GOOGLE_MAP_ID', required: false, note: 'Vector Map ID. Defaults to DEMO_MAP_ID.', value: env.googleMapId },
  { name: 'VITE_API_URL', required: false, note: 'SafePath API base URL.', value: env.apiUrl },
  {
    name: 'VITE_USE_MOCK',
    required: false,
    note: '"true" serves all API calls from local fixtures.',
    value: String(env.useMock),
  },
]

/** Shown instead of a broken map when no Google Maps key is configured. */
export function SetupScreen({ onPreview }: { onPreview: () => void }) {
  return (
    <div className="min-h-dvh bg-bg px-4 pt-[max(2.5rem,env(safe-area-inset-top))] pb-10 text-fg">
      <div className="mx-auto max-w-xl rounded-2xl bg-surface p-6 shadow-float">
        <div className="flex items-center gap-3">
          <Logo />
          <div>
            <h1 className="text-[19px] font-semibold">SafePath needs a Google Maps key</h1>
            <p className="text-[14px] text-muted">The map, place search and business details use the Google Maps Platform.</p>
          </div>
        </div>

        <ol className="mt-5 list-decimal space-y-2 pl-5 text-[15px]">
          <li>
            Copy <code className="rounded bg-surface-2 px-1.5 py-0.5">.env.example</code> to{' '}
            <code className="rounded bg-surface-2 px-1.5 py-0.5">.env.local</code> in{' '}
            <code className="rounded bg-surface-2 px-1.5 py-0.5">frontend/</code>.
          </li>
          <li>
            In Google Cloud Console enable <strong>Maps JavaScript API</strong> and <strong>Places API (New)</strong>, create a
            key, and restrict it to your HTTP referrers.
          </li>
          <li>
            Set <code className="rounded bg-surface-2 px-1.5 py-0.5">VITE_GOOGLE_MAPS_API_KEY</code> and restart{' '}
            <code className="rounded bg-surface-2 px-1.5 py-0.5">npm run dev</code>.
          </li>
        </ol>

        <div className="mt-5 overflow-hidden rounded-xl border border-line">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-2 text-muted">
              <tr>
                <th className="px-3 py-2 font-semibold">Variable</th>
                <th className="px-3 py-2 font-semibold">Current</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {VARS.map((v) => (
                <tr key={v.name}>
                  <td className="px-3 py-2 align-top">
                    <code className="font-semibold">{v.name}</code>
                    {v.required && <span className="ml-1 text-danger">*</span>}
                    <p className="mt-0.5 text-muted">{v.note}</p>
                  </td>
                  <td className={`px-3 py-2 align-top font-mono ${v.value === 'missing' ? 'text-danger' : 'text-muted'}`}>
                    {v.value}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button type="button" className={btnSecondary} onClick={onPreview}>
            Preview without the map
          </button>
          <p className="text-xs text-muted">Route cards, sliders and feedback work; the map and place search are disabled.</p>
        </div>
      </div>
    </div>
  )
}
