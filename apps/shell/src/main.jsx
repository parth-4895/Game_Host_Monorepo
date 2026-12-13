import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import PlayApp from './play/PlayApp.jsx'

// /play/ (index.html): the shell apps/web opens games in. host.html is the dev host page.
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <PlayApp />
  </StrictMode>,
)
