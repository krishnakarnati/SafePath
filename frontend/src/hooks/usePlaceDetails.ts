import { useMapsLibrary } from '@vis.gl/react-google-maps'
import { useEffect, useState } from 'react'
import type { Business } from '../api/types'
import { businessName } from '../lib/business'
import { haversineM } from '../lib/geo'

export interface PlaceDetails {
  name: string
  address: string | null
  rating: number | null
  ratingCount: number | null
  openNow: boolean | null
  hours: string[]
  mapsUri: string | null
  website: string | null
  phone: string | null
  attributions: { provider: string; uri: string | null }[]
}

export type PlaceDetailsState =
  { status: 'loading' } | { status: 'ready'; details: PlaceDetails } | { status: 'notfound' } | { status: 'error' }

const FIELDS = [
  'displayName',
  'formattedAddress',
  'location',
  'rating',
  'userRatingCount',
  'regularOpeningHours',
  'utcOffsetMinutes',
  'businessStatus',
  'googleMapsURI',
  'websiteURI',
  'nationalPhoneNumber',
  'attributions',
]

/**
 * Live Google Places details for an OSM business, fetched on demand (Places API (New),
 * Place.searchByText by name near the business). Kept in component state only — never persisted.
 */
export function usePlaceDetails(business: Business): PlaceDetailsState {
  const places = useMapsLibrary('places')
  const [result, setResult] = useState<{ id: string; state: PlaceDetailsState } | null>(null)

  useEffect(() => {
    if (!places) return
    let cancelled = false
    const setState = (state: PlaceDetailsState) => setResult({ id: business.id, state })
    const here = { lat: business.lat, lng: business.lng }
    const name = businessName({ name: business.name, category: business.category })
    places.Place.searchByText({
      textQuery: name,
      fields: FIELDS,
      locationBias: { center: here, radius: 200 },
      maxResultCount: 3,
    })
      .then(async ({ places: results }) => {
        const nearest = results
          .flatMap((p) => (p.location ? [{ p, d: haversineM(here, p.location.toJSON()) }] : []))
          .sort((a, b) => a.d - b.d)[0]
        if (!nearest || nearest.d > 250) {
          if (!cancelled) setState({ status: 'notfound' })
          return
        }
        const p = nearest.p
        let openNow: boolean | null = null
        try {
          openNow = (await p.isOpen()) ?? null
        } catch {
          openNow = null
        }
        if (cancelled) return
        setState({
          status: 'ready',
          details: {
            name: p.displayName ?? name,
            address: p.formattedAddress ?? null,
            rating: p.rating ?? null,
            ratingCount: p.userRatingCount ?? null,
            openNow: p.businessStatus && p.businessStatus !== 'OPERATIONAL' ? false : openNow,
            hours: p.regularOpeningHours?.weekdayDescriptions ?? [],
            mapsUri: p.googleMapsURI ?? null,
            website: p.websiteURI ?? null,
            phone: p.nationalPhoneNumber ?? null,
            attributions: (p.attributions ?? []).map((a) => ({ provider: a.provider ?? '', uri: a.providerURI ?? null })),
          },
        })
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error' })
      })
    return () => {
      cancelled = true
    }
  }, [places, business.id, business.name, business.category, business.lat, business.lng])

  return result && result.id === business.id ? result.state : { status: 'loading' }
}
