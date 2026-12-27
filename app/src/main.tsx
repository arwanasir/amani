import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import Waitlist from './Waitlist.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {location.pathname.replace(/\/$/, '') === '/waitlist' ? <Waitlist /> : <App />}
  </StrictMode>,
)
