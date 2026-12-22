import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import Wheel, { nextRotation, teamColor } from '../components/Wheel'
import Confetti from '../components/Confetti'
import {
  clearSavedAssignment,
  readSavedAssignment,
  store,
  writeSavedAssignment,
  type SessionInfo,
} from '../lib/store'
import { cleanDisplayName, normalizeName } from '../lib/assignment'

type Phase = 'loading' | 'no-session' | 'not-found' | 'error' | 'form' | 'spinning' | 'result'

interface ResultState {
  displayName: string
  teamName: string
  alreadyAssigned: boolean
  restored: boolean
}

const SPIN_MS = 5200

export default function ParticipantPage({ sessionId }: { sessionId: string | null }) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [session, setSession] = useState<SessionInfo | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [result, setResult] = useState<ResultState | null>(null)
  const [rotation, setRotation] = useState(0)
  const [duration, setDuration] = useState(0)
  const [highlight, setHighlight] = useState<number | null>(null)
  const [celebrate, setCelebrate] = useState(false)
  const pending = useRef<ResultState | null>(null)

  const load = useCallback(async () => {
    if (!sessionId) {
      setPhase('no-session')
      return
    }
    setPhase('loading')
    try {
      const s = await store.getSession(sessionId)
      if (!s) {
        setPhase('not-found')
        return
      }
      setSession(s)

      // Refresh protection: restore a saved assignment if it still exists on the backend.
      const saved = readSavedAssignment(sessionId)
      if (saved) {
        const remote = await store.lookupParticipant(sessionId, saved.normalizedName || saved.displayName)
        if (remote) {
          setResult({
            displayName: remote.display_name,
            teamName: remote.team_name,
            alreadyAssigned: false,
            restored: true,
          })
          setHighlight(s.teams.indexOf(remote.team_name))
          setPhase('result')
          return
        }
        // Admin reset the session (or removed this person): allow spinning again.
        clearSavedAssignment(sessionId)
      }
      setPhase('form')
    } catch (e) {
      setLoadError((e as Error).message)
      setPhase('error')
    }
  }, [sessionId])

  useEffect(() => {
    void load()
  }, [load])

  const finishSpin = useCallback(() => {
    const p = pending.current
    if (!p) return
    pending.current = null
    setResult(p)
    setCelebrate(true)
    setPhase('result')
  }, [])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!sessionId || !session || busy) return
    const display = cleanDisplayName(name)
    if (!display) {
      setError('Please enter your full name.')
      return
    }
    setError(null)
    setBusy(true)
    try {
      // Decide the team FIRST (atomic on the server), then animate to that slice.
      const res = await store.assignTeam(sessionId, display)
      writeSavedAssignment({
        sessionId,
        displayName: res.display_name,
        normalizedName: normalizeName(res.display_name),
        teamName: res.team_name,
      })
      const idx = session.teams.indexOf(res.team_name)
      const next: ResultState = {
        displayName: res.display_name,
        teamName: res.team_name,
        alreadyAssigned: res.already_assigned,
        restored: false,
      }

      if (res.already_assigned || idx < 0) {
        setResult(next)
        setHighlight(idx >= 0 ? idx : null)
        setPhase('result')
        setBusy(false)
        return
      }

      pending.current = next
      setHighlight(null)
      setPhase('spinning')
      const turns = 4 + Math.floor(Math.random() * 3) // 4..6 full rotations
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      const ms = reduce ? 800 : SPIN_MS
      // Let the browser paint the "spinning" state before starting the transition.
      requestAnimationFrame(() => {
        setDuration(ms)
        setRotation((r) => nextRotation(r, idx, session.teams.length, turns))
      })
      // Safety net in case transitionend doesn't fire.
      window.setTimeout(() => {
        if (pending.current) {
          setHighlight(idx)
          finishSpin()
        }
      }, ms + 400)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const teams = session?.teams ?? []

  return (
    <main className="page participant">
      <header className="hero">
        <p className="eyebrow">🎡 Team Splitter</p>
        <h1>{session?.title ?? 'Spin the Wheel'}</h1>
        {phase === 'form' || phase === 'spinning' ? (
          <p className="subtitle">Enter your full name and spin to discover your team!</p>
        ) : null}
      </header>

      {phase === 'loading' && <div className="card center muted">Loading…</div>}

      {phase === 'no-session' && (
        <div className="card center">
          <h2>Welcome!</h2>
          <p>Scan the QR code shown by your organizer to join, or open the admin page to create a session.</p>
          <a className="btn secondary" href="?admin=1">
            Open Admin
          </a>
        </div>
      )}

      {phase === 'not-found' && (
        <div className="card center">
          <h2>Session not found</h2>
          <p>
            The session <code>{sessionId}</code> doesn't exist yet. Ask the organizer to create it, then scan the QR
            code again.
          </p>
        </div>
      )}

      {phase === 'error' && (
        <div className="card center">
          <h2>Couldn't connect</h2>
          <p className="error">{loadError}</p>
          <button className="btn secondary" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}

      {(phase === 'form' || phase === 'spinning' || phase === 'result') && session && (
        <>
          <Wheel
            teams={teams}
            rotation={rotation}
            durationMs={duration}
            highlightIndex={phase === 'result' ? highlight : null}
            onSpinEnd={() => {
              if (pending.current && session) {
                setHighlight(session.teams.indexOf(pending.current.teamName))
                finishSpin()
              }
            }}
          />

          {phase === 'form' && (
            <form className="card name-form" onSubmit={onSubmit}>
              <label htmlFor="fullName">Full name</label>
              <input
                id="fullName"
                type="text"
                inputMode="text"
                autoComplete="name"
                autoCapitalize="words"
                maxLength={80}
                placeholder="Enter your full name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
              {error && <p className="error">{error}</p>}
              <button className="btn primary big" type="submit" disabled={busy || !cleanDisplayName(name)}>
                {busy ? 'Checking…' : '🎰 Spin the Wheel'}
              </button>
              <p className="hint">Use your first and last name so nobody else picks your name by mistake.</p>
            </form>
          )}

          {phase === 'spinning' && (
            <div className="card center spinning-msg" aria-live="polite">
              <div className="spinner" />
              <p>Good luck, {cleanDisplayName(name)}…</p>
            </div>
          )}

          {phase === 'result' && result && (
            <TeamResult result={result} teams={teams} celebrate={celebrate} />
          )}
        </>
      )}
    </main>
  )
}

function TeamResult({ result, teams, celebrate }: { result: ResultState; teams: string[]; celebrate: boolean }) {
  const idx = teams.indexOf(result.teamName)
  const color = idx >= 0 ? teamColor(idx) : '#6c63ff'
  return (
    <section className={`card result ${celebrate ? 'pop' : ''}`} style={{ ['--team-color' as string]: color }}>
      {celebrate && <Confetti colors={teams.map((_, i) => teamColor(i))} />}
      <p className="result-name">Hi {result.displayName}!</p>
      {result.alreadyAssigned ? (
        <p className="result-msg">You're already on this team! 👋</p>
      ) : result.restored ? (
        <p className="result-msg">Welcome back! You're on:</p>
      ) : (
        <p className="result-msg">🎉 Congratulations! You're on:</p>
      )}
      <div className="team-badge">{result.teamName}</div>
      <p className="hint">Your team is saved. You can refresh or open this link on another device with the same name.</p>
    </section>
  )
}
