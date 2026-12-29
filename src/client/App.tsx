import { lazy, Suspense, useSyncExternalStore } from 'react'
import { Home } from './Home'
import { findPass } from './passes'
import { Room } from './Room'
import { navigate, watchPath } from './router'

const Admin = lazy(() => import('./Admin'))
const Rules = lazy(() => import('./Rules'))

export function App() {
  const path = useSyncExternalStore(watchPath, () => location.pathname)
  if (path === '/admin') {
    return (
      <Suspense>
        <Admin />
      </Suspense>
    )
  }
  if (path === '/rules') {
    return (
      <Suspense>
        <Rules />
      </Suspense>
    )
  }
  const pin = path.match(/^\/r\/(\d{4})$/)?.[1]
  const pass = pin && findPass(pin)
  if (pass) return <Room key={pass.id} pass={pass} onLeave={(notice) => navigate('/', { notice })} />
  return <Home key={path} pin={pin} inviteKey={path === '/j' ? location.hash.slice(1) : undefined} />
}
