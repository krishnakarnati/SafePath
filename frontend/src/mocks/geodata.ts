/**
 * Hand-drawn mock geography for Waterloo, Ontario. Coordinates follow real streets closely enough
 * for a demo but are not survey-accurate. All arrays are [lng, lat].
 */
import type { LightingState, LngLat } from '../api/types'

export interface Leg {
  name: string
  coords: LngLat[]
  lighting: LightingState
  /** Base "no open businesses nearby" penalty at night (0–1). */
  activity: number
  /** Distance-to-police/hospital penalty (0–1). */
  police: number
  /** Late-night bar area penalty (0–1). */
  bars: number
}

// --- Shared street pieces --------------------------------------------------

const RING_ROAD_NE: Leg = {
  name: 'Ring Road',
  coords: [
    [-80.5421, 43.4728],
    [-80.5412, 43.4731],
    [-80.54, 43.4731],
    [-80.5391, 43.4726],
  ],
  lighting: 'none',
  activity: 0.7,
  police: 1,
  bars: 0,
}

const UNIVERSITY_PLAZA: Leg = {
  name: 'University Avenue West',
  coords: [
    [-80.5391, 43.4726],
    [-80.538, 43.4724],
    [-80.537, 43.4725],
    [-80.5355, 43.4727],
    [-80.534, 43.473],
    [-80.5318, 43.4735],
  ],
  lighting: 'lit',
  activity: 0.05,
  police: 1,
  bars: 0.05,
}

const UNIVERSITY_EAST: Leg = {
  name: 'University Avenue West',
  coords: [
    [-80.5318, 43.4735],
    [-80.53, 43.474],
    [-80.5283, 43.4744],
    [-80.5268, 43.4747],
  ],
  lighting: 'lit',
  activity: 0.35,
  police: 1,
  bars: 0.1,
}

const KING_NORTH_UPPER: Leg = {
  name: 'King Street North',
  coords: [
    [-80.5268, 43.4747],
    [-80.5262, 43.4733],
    [-80.5256, 43.4718],
    [-80.525, 43.4703],
    [-80.5243, 43.4688],
    [-80.5235, 43.4674],
  ],
  lighting: 'lit',
  activity: 0.25,
  police: 0.7,
  bars: 0.15,
}

const KING_NORTH_UPTOWN: Leg = {
  name: 'King Street North',
  coords: [
    [-80.5235, 43.4674],
    [-80.5228, 43.4666],
    [-80.522, 43.4659],
    [-80.5213, 43.4652],
    [-80.5206, 43.4646],
    [-80.5204, 43.4643],
  ],
  lighting: 'lit',
  activity: 0,
  police: 0.4,
  bars: 0.55,
}

const ALBERT: Leg = {
  name: 'Albert Street',
  coords: [
    [-80.5318, 43.4735],
    [-80.5312, 43.472],
    [-80.5305, 43.4705],
    [-80.5297, 43.469],
    [-80.5288, 43.4675],
    [-80.5278, 43.4662],
  ],
  lighting: 'lit',
  activity: 0.85,
  police: 0.9,
  bars: 0,
}

const ERB_FROM_ALBERT: Leg = {
  name: 'Erb Street West',
  coords: [
    [-80.5278, 43.4662],
    [-80.5262, 43.4656],
    [-80.5245, 43.4651],
    [-80.523, 43.4648],
    [-80.5213, 43.4645],
    [-80.5204, 43.4643],
  ],
  lighting: 'lit',
  activity: 0.4,
  police: 0.5,
  bars: 0.2,
}

const RING_ROAD_S: Leg = {
  name: 'Ring Road',
  coords: [
    [-80.5421, 43.4728],
    [-80.5414, 43.4718],
    [-80.5404, 43.4708],
  ],
  lighting: 'none',
  activity: 0.9,
  police: 1,
  bars: 0,
}

const SEAGRAM: Leg = {
  name: 'Seagram Drive',
  coords: [
    [-80.5404, 43.4708],
    [-80.539, 43.4697],
    [-80.5375, 43.4688],
  ],
  lighting: 'partial',
  activity: 0.95,
  police: 1,
  bars: 0,
}

const LAUREL_TRAIL: Leg = {
  name: 'Laurel Trail (Waterloo Park)',
  coords: [
    [-80.5375, 43.4688],
    [-80.5358, 43.468],
    [-80.534, 43.4673],
    [-80.532, 43.4668],
    [-80.53, 43.4663],
    [-80.5282, 43.4659],
  ],
  lighting: 'none',
  activity: 1,
  police: 1,
  bars: 0,
}

const ERB_FROM_PARK: Leg = {
  name: 'Erb Street West',
  coords: [
    [-80.5282, 43.4659],
    [-80.5262, 43.4656],
    [-80.5245, 43.4651],
    [-80.523, 43.4648],
    [-80.5213, 43.4645],
    [-80.5204, 43.4643],
  ],
  lighting: 'lit',
  activity: 0.4,
  police: 0.5,
  bars: 0.2,
}

/** UW Davis Centre → Uptown Waterloo Public Square, three alternatives. */
export const DC_TO_UPTOWN = {
  origin: { lat: 43.4728, lng: -80.5421 },
  destination: { lat: 43.4643, lng: -80.5204 },
  fastest: [RING_ROAD_S, SEAGRAM, LAUREL_TRAIL, ERB_FROM_PARK],
  balanced: [RING_ROAD_NE, UNIVERSITY_PLAZA, ALBERT, ERB_FROM_ALBERT],
  comfort: [RING_ROAD_NE, UNIVERSITY_PLAZA, UNIVERSITY_EAST, KING_NORTH_UPPER, KING_NORTH_UPTOWN],
} as const

/** Every mock street, used to place mock streetlights. */
export const ALL_LEGS: Leg[] = [
  RING_ROAD_NE,
  UNIVERSITY_PLAZA,
  UNIVERSITY_EAST,
  KING_NORTH_UPPER,
  KING_NORTH_UPTOWN,
  ALBERT,
  ERB_FROM_ALBERT,
  RING_ROAD_S,
  SEAGRAM,
  LAUREL_TRAIL,
]

/** Rough outline of the Waterloo Region service area (Kitchener, Waterloo, Cambridge). */
export const STUDY_AREA: LngLat[] = [
  [-80.62, 43.52],
  [-80.5, 43.528],
  [-80.4, 43.5],
  [-80.27, 43.42],
  [-80.255, 43.34],
  [-80.33, 43.332],
  [-80.43, 43.38],
  [-80.55, 43.41],
  [-80.625, 43.46],
  [-80.62, 43.52],
]

export interface MockBusinessSeed {
  id: string
  name: string
  category: string
  lat: number
  lng: number
  opening_hours: string | null
}

export const BUSINESS_SEEDS: MockBusinessSeed[] = [
  // University Ave / Phillip St plaza
  {
    id: 'node/2390234',
    name: 'Campus Pizza',
    category: 'restaurant',
    lat: 43.4729,
    lng: -80.5375,
    opening_hours: 'Mo-Su 11:00-03:00',
  },
  {
    id: 'node/3301871',
    name: 'Sweet Dreams Teashop',
    category: 'cafe',
    lat: 43.4724,
    lng: -80.5366,
    opening_hours: 'Mo-Su 11:00-23:00',
  },
  {
    id: 'node/1183542',
    name: "Mel's Diner",
    category: 'restaurant',
    lat: 43.4727,
    lng: -80.5358,
    opening_hours: 'Mo-Su 08:00-03:00',
  },
  { id: 'node/4410293', name: '7-Eleven', category: 'convenience', lat: 43.4731, lng: -80.5345, opening_hours: '24/7' },
  {
    id: 'node/5520118',
    name: 'Lazeez Shawarma',
    category: 'fast_food',
    lat: 43.4728,
    lng: -80.5362,
    opening_hours: 'Mo-Su 11:00-04:00',
  },
  {
    id: 'node/2280941',
    name: 'Shoppers Drug Mart',
    category: 'pharmacy',
    lat: 43.4722,
    lng: -80.5352,
    opening_hours: 'Mo-Su 08:00-24:00',
  },
  {
    id: 'node/6671204',
    name: 'Kenzo Ramen',
    category: 'restaurant',
    lat: 43.4733,
    lng: -80.5338,
    opening_hours: 'Mo-Su 11:30-22:00',
  },
  {
    id: 'node/6671877',
    name: "Gol's Lanzhou Noodle",
    category: 'restaurant',
    lat: 43.4736,
    lng: -80.5325,
    opening_hours: 'Mo-Su 11:00-22:00',
  },
  // King St N between Laurier and Bridgeport
  {
    id: 'node/3109954',
    name: "Phil's Grandson's Place",
    category: 'bar',
    lat: 43.4728,
    lng: -80.5259,
    opening_hours: 'We-Sa 21:00-02:00',
  },
  {
    id: 'node/2900113',
    name: 'Starbucks',
    category: 'cafe',
    lat: 43.4745,
    lng: -80.5272,
    opening_hours: 'Mo-Fr 06:30-22:00; Sa,Su 07:00-22:00',
  },
  {
    id: 'node/2900520',
    name: 'Pizza Pizza',
    category: 'fast_food',
    lat: 43.4741,
    lng: -80.5266,
    opening_hours: 'Mo-Su 11:00-02:00',
  },
  { id: 'node/7012345', name: 'Shinwa Ramen', category: 'restaurant', lat: 43.4712, lng: -80.5252, opening_hours: null },
  { id: 'node/2988112', name: 'Circle K', category: 'convenience', lat: 43.47, lng: -80.5249, opening_hours: '24/7' },
  {
    id: 'node/1742290',
    name: 'Kismet Restaurant',
    category: 'restaurant',
    lat: 43.4683,
    lng: -80.524,
    opening_hours: 'Mo-Su 11:00-22:00',
  },
  {
    id: 'node/1742555',
    name: "Ethel's Lounge",
    category: 'bar',
    lat: 43.4673,
    lng: -80.5236,
    opening_hours: 'Mo-Su 11:30-02:00',
  },
  // Uptown Waterloo
  {
    id: 'node/1650021',
    name: 'Uptown Variety',
    category: 'convenience',
    lat: 43.4662,
    lng: -80.5226,
    opening_hours: 'Mo-Su 08:00-23:00',
  },
  {
    id: 'node/1650388',
    name: 'Princess Cinemas',
    category: 'cinema',
    lat: 43.4661,
    lng: -80.5214,
    opening_hours: 'Mo-Su 12:00-23:30',
  },
  { id: 'node/1650777', name: 'Chainsaw', category: 'bar', lat: 43.4655, lng: -80.5221, opening_hours: 'Mo-Su 16:00-02:00' },
  {
    id: 'node/1651002',
    name: 'Starbucks Uptown',
    category: 'cafe',
    lat: 43.465,
    lng: -80.5214,
    opening_hours: 'Mo-Su 06:00-21:00',
  },
  {
    id: 'node/1651240',
    name: 'Abe Erb Brewing',
    category: 'pub',
    lat: 43.4648,
    lng: -80.521,
    opening_hours: 'Mo-Su 11:30-01:00',
  },
  {
    id: 'node/1651399',
    name: 'Shoppers Drug Mart Uptown',
    category: 'pharmacy',
    lat: 43.4636,
    lng: -80.5208,
    opening_hours: 'Mo-Su 08:00-22:00',
  },
  {
    id: 'node/1651555',
    name: 'Lion Brewery Restaurant',
    category: 'pub',
    lat: 43.4644,
    lng: -80.5236,
    opening_hours: 'Mo-Su 11:00-01:00',
  },
  // Albert St / Erb St
  {
    id: 'node/8801001',
    name: 'Albert Street Variety',
    category: 'convenience',
    lat: 43.4705,
    lng: -80.5303,
    opening_hours: 'Mo-Sa 09:00-21:00',
  },
  {
    id: 'node/8801230',
    name: 'Seven Shores Urban Market',
    category: 'cafe',
    lat: 43.4652,
    lng: -80.5245,
    opening_hours: 'Mo-Su 08:00-18:00',
  },
  {
    id: 'node/8801444',
    name: "Vincenzo's",
    category: 'supermarket',
    lat: 43.4666,
    lng: -80.5248,
    opening_hours: 'Mo-Sa 08:00-21:00; Su 09:00-18:00',
  },
  // Downtown Kitchener
  {
    id: 'node/9100101',
    name: 'Matter of Taste Coffee',
    category: 'cafe',
    lat: 43.451,
    lng: -80.488,
    opening_hours: 'Mo-Su 07:00-22:00',
  },
  {
    id: 'node/9100222',
    name: 'The Grand Trunk Saloon',
    category: 'bar',
    lat: 43.4506,
    lng: -80.4905,
    opening_hours: 'Mo-Su 16:00-02:00',
  },
  { id: 'node/9100333', name: 'Rexall', category: 'pharmacy', lat: 43.4521, lng: -80.4941, opening_hours: 'Mo-Su 08:00-22:00' },
  { id: 'node/9100444', name: 'Café Pyrus', category: 'cafe', lat: 43.4514, lng: -80.4919, opening_hours: 'Mo-Su 08:00-17:00' },
  {
    id: 'node/9100555',
    name: 'Kitchener Market Variety',
    category: 'convenience',
    lat: 43.4498,
    lng: -80.4868,
    opening_hours: null,
  },
]

/** Police stations and hospitals (OSM, after the backend's HELP_EXCLUDE and region filters). */
export const HELP_SEEDS: MockBusinessSeed[] = [
  { id: 'way/227075330', name: 'North Division', category: 'police', lat: 43.48226, lng: -80.52297, opening_hours: null },
  {
    id: 'node/1563802049',
    name: 'University of Waterloo Campus Police Station',
    category: 'police',
    lat: 43.47435,
    lng: -80.54272,
    opening_hours: null,
  },
  {
    id: 'way/118662109',
    name: 'Wilfrid Laurier University Special Constable Service',
    category: 'police',
    lat: 43.47538,
    lng: -80.5243,
    opening_hours: null,
  },
  { id: 'way/67792397', name: 'Central Division', category: 'police', lat: 43.45378, lng: -80.4828, opening_hours: null },
  {
    id: 'way/144803730',
    name: 'Waterloo Regional Police Headquarters',
    category: 'police',
    lat: 43.41858,
    lng: -80.38785,
    opening_hours: null,
  },
  {
    id: 'way/67781152',
    name: 'Waterloo Regional Police - South Division',
    category: 'police',
    lat: 43.3822,
    lng: -80.32116,
    opening_hours: null,
  },
  {
    id: 'way/1213761164',
    name: 'Ontario Provincial Police Cambridge Detachment',
    category: 'police',
    lat: 43.44753,
    lng: -80.3206,
    opening_hours: null,
  },
  { id: 'way/140180455', name: 'WRHN @ Midtown', category: 'hospital', lat: 43.45629, lng: -80.51205, opening_hours: null },
  {
    id: 'relation/14195069',
    name: 'WRHN @ Queen’s Blvd.',
    category: 'hospital',
    lat: 43.43888,
    lng: -80.50137,
    opening_hours: null,
  },
  { id: 'way/701666033', name: 'WRHN @ Chicopee', category: 'hospital', lat: 43.42549, lng: -80.41163, opening_hours: null },
  {
    id: 'way/781397655',
    name: 'Cambridge Memorial Hospital',
    category: 'hospital',
    lat: 43.37836,
    lng: -80.32881,
    opening_hours: null,
  },
]
