import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import AsyncShellApp from './AsyncShellApp.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AsyncShellApp />
  </StrictMode>,
)
