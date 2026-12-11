import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { PhoneApp } from './PhoneApp.tsx'

// The phone remote (Jackbox-style) lives at #/phone; the main app is the
// default. Hash routing keeps it a single SPA (no extra server route needed).
const isPhone = window.location.hash === '#/phone'

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isPhone ? <PhoneApp /> : <App />}</StrictMode>,
)
