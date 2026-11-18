import type { Business } from '../api/types'

const CATEGORY_LABEL: Record<string, string> = {
  restaurant: 'Restaurant',
  cafe: 'Café',
  fast_food: 'Fast food',
  bar: 'Bar',
  pub: 'Pub',
  nightclub: 'Nightclub',
  convenience: 'Convenience store',
  supermarket: 'Grocery',
  pharmacy: 'Pharmacy',
  cinema: 'Cinema',
  fuel: 'Gas station',
  police: 'Police station',
  hospital: 'Hospital',
  // OSM shop values whose raw form reads oddly to people
  alcohol: 'Liquor store',
  beauty: 'Beauty salon',
  bicycle: 'Bike shop',
  books: 'Bookstore',
  cannabis: 'Cannabis store',
  car: 'Car dealer',
  car_parts: 'Auto parts',
  charity: 'Charity shop',
  chemist: 'Drugstore',
  clothes: 'Clothing store',
  copyshop: 'Print shop',
  doityourself: 'Hardware store',
  dry_cleaning: 'Dry cleaner',
  'e-cigarette': 'Vape shop',
  electronics: 'Electronics store',
  erotic: 'Adult store',
  fitness_centre: 'Gym',
  furniture: 'Furniture store',
  gift: 'Gift shop',
  hairdresser: 'Hair salon',
  interior_decoration: 'Home decor',
  jewelry: 'Jewellery store',
  laundry: 'Laundromat',
  mobile_phone: 'Phone store',
  music: 'Music store',
  pet: 'Pet store',
  second_hand: 'Second-hand store',
  shoes: 'Shoe store',
  sports: 'Sporting goods',
  storage_rental: 'Storage',
  tattoo: 'Tattoo studio',
  toys: 'Toy store',
  trade: 'Trade supplies',
}

export function categoryLabel(category: string): string {
  const key = category.replace(/^shop:/, '')
  return CATEGORY_LABEL[key] ?? key.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
}

/** Display name; a few OSM businesses have none, so fall back to the category. */
export function businessName(b: Pick<Business, 'name' | 'category'>): string {
  return b.name ?? categoryLabel(b.category)
}

/** `when` e.g. "now" or "at 11:00 p.m." — appended to Open/Closed when given. */
/** "21:00" (backend, local 24-hour) → "9:00 p.m.", matching formatClock. */
function twelveHour(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a.m.' : 'p.m.'}`
}

export function openStatus(b: Business, when?: string): { text: string; tone: 'open' | 'closed' | 'unknown' } {
  const at = when ? ` ${when}` : ''
  if (b.open === true) return { text: `Open${at}${b.closes_at ? ` · until ${twelveHour(b.closes_at)}` : ''}`, tone: 'open' }
  if (b.open === false) return { text: `Closed${at}`, tone: 'closed' }
  return { text: 'Hours unknown', tone: 'unknown' }
}

export function googleMapsSearchUrl(b: Business): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${businessName(b)} ${b.lat},${b.lng}`)}`
}
