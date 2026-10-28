import { createContext, useContext } from 'react'

/** True when the Google Maps JS API is configured (an APIProvider is mounted above). */
export const MapsAvailableContext = createContext(false)
export const useMapsAvailable = () => useContext(MapsAvailableContext)
