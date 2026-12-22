import { useEffect, useState } from 'react'
import ParticipantPage from './pages/ParticipantPage'
import AdminPage from './pages/AdminPage'

interface Route {
  admin: boolean
  sessionId: string | null
}

function parseRoute(): Route {
  const params = new URLSearchParams(window.location.search)
  const admin = params.get('admin') === '1' || params.get('admin') === 'true'
  const sessionId = params.get('session')?.trim() || null
  return { admin, sessionId }
}

export default function App() {
  const [route, setRoute] = useState<Route>(parseRoute)

  useEffect(() => {
    const onPop = () => setRoute(parseRoute())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const adminHref = route.sessionId ? `?session=${encodeURIComponent(route.sessionId)}&admin=1` : '?admin=1'
  const homeHref = route.sessionId ? `?session=${encodeURIComponent(route.sessionId)}` : '?'

  return (
    <div className="app-shell">
      <div className="bg-blobs" aria-hidden="true" />
      {route.admin ? <AdminPage sessionId={route.sessionId} /> : <ParticipantPage sessionId={route.sessionId} />}
      <footer className="site-footer">
        {route.admin ? <a href={homeHref}>← Back to wheel</a> : <a href={adminHref}>Admin</a>}
      </footer>
    </div>
  )
}
