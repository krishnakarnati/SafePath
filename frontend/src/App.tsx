import { APIProvider } from '@vis.gl/react-google-maps'
import { useState } from 'react'
import { PlannerPage } from './components/PlannerPage'
import { SetupScreen } from './components/SetupScreen'
import { useAppRoute } from './hooks/useAppRoute'
import { useTheme } from './hooks/useTheme'
import { env, hasMapsKey } from './lib/env'
import { MapsAvailableContext } from './lib/mapsAvailable'
import { StudyPage } from './study/StudyPage'

export default function App() {
  const theme = useTheme()
  const route = useAppRoute()
  const [preview, setPreview] = useState(false)

  const page = route === 'study' ? <StudyPage theme={theme} /> : <PlannerPage theme={theme} />

  if (!hasMapsKey) {
    if (!preview) return <SetupScreen onPreview={() => setPreview(true)} />
    return <MapsAvailableContext.Provider value={false}>{page}</MapsAvailableContext.Provider>
  }

  return (
    <APIProvider apiKey={env.googleMapsApiKey} libraries={['places', 'marker']} region="CA" language="en">
      <MapsAvailableContext.Provider value={true}>{page}</MapsAvailableContext.Provider>
    </APIProvider>
  )
}
