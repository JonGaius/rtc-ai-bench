import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import type { BenchApi } from '../electron/preload'
import './app.scss'

declare global {
  interface Window {
    bench: BenchApi
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
