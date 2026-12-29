import { useEffect } from 'react'
import { navigate } from './router'
import { SITE_NAME } from './site'
import { ThemeButton } from './ui'

const RULES = [
  [
    'Be decent',
    'Do not use a room for anything illegal, for threats or harassment, for sexual content involving minors, for malware or scams, or to share private details about someone without their consent. Rooms that break this are closed, and the people in them can be blocked.',
  ],
  [
    'What we can see',
    'Rooms are not private from us. The admins can read every message and open every file while a room exists. Do not share passwords or anything you could not bear a stranger reading.',
  ],
  [
    'When it is erased',
    'A room erases itself 10 minutes after the last person leaves, or at once when the person who opened it ends it. Its messages, files and names go with it, and we cannot bring them back.',
  ],
  [
    'Unless it was reported',
    'Anyone in a room can report it from the room’s own panel. A reported room still closes for everyone in it, but the admins keep it for up to 24 hours more so they can look. Then it is erased too. We do not show anyone who made the report.',
  ],
  [
    'What we keep about you',
    'No account, no name, no email, no tracking. To stop people guessing numbers, we keep a scrambled form of your network address, for a day at most or for as long as a room you are in exists. Your browser keeps a cookie for each room so you can come back to it.',
  ],
  [
    'Notifications',
    'If you turn them on, the room keeps an address your browser gives it, and drops it when you leave or the room closes. Messages travel encrypted through your browser maker’s own service.',
  ],
] as const

export default function Rules() {
  useEffect(() => {
    document.title = `Rules · ${SITE_NAME}`
    scrollTo(0, 0)
  }, [])
  return (
    <main className="rules">
      <header>
        <a
          className="wordmark"
          href="/"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return
            e.preventDefault()
            navigate('/')
          }}
        >
          {SITE_NAME.toLowerCase()}
        </a>
        <ThemeButton />
      </header>
      <h1>Short rules for short‑lived rooms.</h1>
      <dl>
        {RULES.map(([title, text]) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </main>
  )
}
