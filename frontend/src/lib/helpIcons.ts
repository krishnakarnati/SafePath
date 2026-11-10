/** Icons for police stations and hospitals, shared by the map layer, legend and lists. */

/** Distinct by shape as well as colour: police = blue circle with a shield, hospital = red square with a cross. */
const HELP_SVG: Record<'police' | 'hospital', string> = {
  police:
    '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#1a56db" stroke="#fff" stroke-width="1.5"/><path d="M12 5.5 7 7.6v3.6c0 3.2 2.1 5.9 5 6.8 2.9-.9 5-3.6 5-6.8V7.6l-5-2.1Z" fill="#fff"/></svg>',
  hospital:
    '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="5" fill="#d93025" stroke="#fff" stroke-width="1.5"/><path d="M10 6h4v4h4v4h-4v4h-4v-4H6v-4h4z" fill="#fff"/></svg>',
}
/** An inline SVG as an image URL (shared with the business badge). */
export const toUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
const URLS = { police: toUrl(HELP_SVG.police), hospital: toUrl(HELP_SVG.hospital) }

/** Map/list icon for a police station or hospital (`Business.category`). */
export const helpIconUrl = (category: string): string => (category === 'police' ? URLS.police : URLS.hospital)

export const isHelpPlace = (category: string): boolean => category === 'police' || category === 'hospital'
