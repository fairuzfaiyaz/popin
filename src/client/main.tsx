import '@fontsource-variable/besley/wght.css'
import '@fontsource-variable/schibsted-grotesk/wght.css'
import '@fontsource/commit-mono/400.css'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
