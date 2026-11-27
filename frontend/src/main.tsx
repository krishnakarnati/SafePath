import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { startAnalytics } from './lib/analytics'
import { persistInstalledStorage } from './lib/storage'
import './index.css'

const root = document.getElementById('root')
if (!root) throw new Error('#root element missing')

persistInstalledStorage()
startAnalytics()

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
