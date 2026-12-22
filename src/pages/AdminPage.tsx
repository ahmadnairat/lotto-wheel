import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import QRCode from 'qrcode'
import { teamColor } from '../components/Wheel'
import {
  store,
  validateSessionId,
  validateTeams,
  type SessionDetails,
  type SessionInfo,
} from '../lib/store'
import { cleanDisplayName } from '../lib/assignment'

const LAST_SESSION_KEY = 'team_splitter_admin_last_session'
const pinKey = (id: string) => `team_splitter_admin_pin_${id}`
const POLL_MS = 4000

const DEFAULT_TEAMS = ['Team 1', 'Team 2', 'Team 3', 'Team 4']

export function joinUrl(sessionId: string): string {
  return `${window.location.origin}${window.location.pathname}?session=${encodeURIComponent(sessionId)}`
}

function randomSlug(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789'
  let s = ''
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)]
  return s
}

function readLS(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? sessionStorage.getItem(key)
  } catch {
    return null
  }
}

export default function AdminPage({ sessionId }: { sessionId: string | null }) {
  const [activeId, setActiveId] = useState<string | null>(() => sessionId ?? readLS(LAST_SESSION_KEY))
  const [session, setSession] = useState<SessionInfo | null>(null)
  const [details, setDetails] = useState<SessionDetails | null>(null)
  const [pin, setPin] = useState<string>(() => {
    const id = sessionId ?? readLS(LAST_SESSION_KEY)
    if (!id) return ''
    try {
      return sessionStorage.getItem(pinKey(id)) ?? ''
    } catch {
      return ''
    }
  })
  const [locked, setLocked] = useState(false)
  const [pinInput, setPinInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  // Load session + details
  const refresh = useCallback(
    async (id: string, usePin: string, silent = false) => {
      if (!silent) setLoading(true)
      try {
        const s = await store.getSession(id)
        setSession(s)
        if (!s) {
          setDetails(null)
          setEditing(true)
          setLocked(false)
          return
        }
        try {
          const d = await store.getSessionDetails(id, usePin)
          setDetails(d)
          setLocked(false)
        } catch (e) {
          if ((e as { code?: string }).code === 'INVALID_ADMIN_PIN') {
            setLocked(true)
            setDetails(null)
          } else {
            throw e
          }
        }
      } catch (e) {
        setNotice((e as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [],
  )

  useEffect(() => {
    if (activeId) void refresh(activeId, pin)
    else {
      setLoading(false)
      setEditing(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  // Auto-refresh: realtime subscription (Supabase) + polling fallback.
  useEffect(() => {
    if (!activeId || !session || locked || editing) return
    const unsub = store.subscribe(activeId, () => void refresh(activeId, pin, true))
    const t = window.setInterval(() => void refresh(activeId, pin, true), POLL_MS)
    return () => {
      unsub()
      window.clearInterval(t)
    }
  }, [activeId, session, locked, editing, pin, refresh])

  function selectSession(id: string) {
    setActiveId(id)
    setEditing(false)
    setNotice(null)
    try {
      localStorage.setItem(LAST_SESSION_KEY, id)
      setPin(sessionStorage.getItem(pinKey(id)) ?? '')
    } catch {
      setPin('')
    }
    const url = new URL(window.location.href)
    url.searchParams.set('admin', '1')
    url.searchParams.set('session', id)
    window.history.replaceState(null, '', url.toString())
  }

  async function unlock(e: FormEvent) {
    e.preventDefault()
    if (!activeId) return
    try {
      const d = await store.getSessionDetails(activeId, pinInput)
      setDetails(d)
      setPin(pinInput)
      setLocked(false)
      try {
        sessionStorage.setItem(pinKey(activeId), pinInput)
      } catch {
        /* ignore */
      }
      setPinInput('')
    } catch (err) {
      setNotice((err as Error).message)
    }
  }

  const modeLabel = store.mode === 'supabase' ? 'Supabase Live' : 'Local Demo Mode'

  return (
    <main className="page admin">
      <header className="hero admin-hero">
        <div>
          <p className="eyebrow">⚙️ Admin</p>
          <h1>Team Splitter</h1>
        </div>
        <span className={`pill ${store.mode}`} title={store.mode === 'local' ? 'No Supabase env vars set: data is stored in this browser only.' : 'Connected to Supabase.'}>
          <i /> {modeLabel}
        </span>
      </header>

      {store.mode === 'local' && (
        <p className="banner">
          Local Demo Mode: sessions and participants are saved only in this browser. Configure Supabase to share data
          across devices (see README).
        </p>
      )}

      {notice && (
        <p className="banner error" onClick={() => setNotice(null)}>
          {notice}
        </p>
      )}

      {loading ? (
        <div className="card center muted">Loading…</div>
      ) : locked && activeId ? (
        <form className="card name-form" onSubmit={unlock}>
          <h2>Session “{activeId}” is PIN-protected</h2>
          <label htmlFor="pin">Admin PIN</label>
          <input id="pin" type="password" value={pinInput} onChange={(e) => setPinInput(e.target.value)} autoFocus />
          <button className="btn primary" type="submit">
            Unlock
          </button>
          <button className="btn link" type="button" onClick={() => { setActiveId(null); setLocked(false); setEditing(true) }}>
            Create or open another session
          </button>
        </form>
      ) : editing || !session ? (
        <SessionEditor
          initialId={activeId}
          existing={session}
          currentPin={pin}
          onSaved={(info, newPin) => {
            if (newPin !== undefined) {
              const effective = newPin === '' ? '' : newPin || pin
              setPin(effective)
              try {
                sessionStorage.setItem(pinKey(info.id), effective)
              } catch {
                /* ignore */
              }
            }
            selectSession(info.id)
            void refresh(info.id, newPin === '' ? '' : newPin || pin)
          }}
          onCancel={session ? () => setEditing(false) : undefined}
        />
      ) : (
        activeId && (
          <Dashboard
            session={session}
            details={details}
            pin={pin}
            onEdit={() => setEditing(true)}
            onRefresh={() => void refresh(activeId, pin)}
            onNew={() => {
              setActiveId(null)
              setSession(null)
              setDetails(null)
              setEditing(true)
            }}
            onReset={async () => {
              await store.resetSession(activeId, pin)
              await refresh(activeId, pin, true)
            }}
          />
        )
      )}

      <p className="footer-links">
        {activeId && session && (
          <a href={`?session=${encodeURIComponent(activeId)}`}>Open participant page →</a>
        )}
      </p>
    </main>
  )
}

/* ------------------------------------------------------------------ */

function SessionEditor({
  initialId,
  existing,
  currentPin,
  onSaved,
  onCancel,
}: {
  initialId: string | null
  existing: SessionInfo | null
  currentPin: string
  onSaved: (info: SessionInfo, newPin: string | undefined) => void
  onCancel?: () => void
}) {
  const isEdit = !!existing
  const [id, setId] = useState(existing?.id ?? initialId ?? randomSlug())
  const [title, setTitle] = useState(existing?.title ?? 'Team Draw')
  const [teams, setTeams] = useState<string[]>(existing?.teams ?? DEFAULT_TEAMS)
  const [pinMode, setPinMode] = useState<'keep' | 'set' | 'remove'>(existing?.has_pin ? 'keep' : 'set')
  const [newPin, setNewPin] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openId, setOpenId] = useState(initialId && !existing ? initialId : '')

  function updateTeam(i: number, v: string) {
    setTeams((t) => t.map((x, j) => (j === i ? v : x)))
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const sid = id.trim()
    if (!validateSessionId(sid)) {
      setError('Session ID may only contain letters, numbers, "-" and "_" (max 64).')
      return
    }
    const teamErr = validateTeams(teams)
    if (teamErr) {
      setError(teamErr)
      return
    }
    let newAdminPin: string | undefined
    if (pinMode === 'set') {
      if (!isEdit) newAdminPin = newPin.trim() || undefined
      else if (newPin.trim()) newAdminPin = newPin.trim()
      else if (existing?.has_pin) {
        setError('Enter the new PIN, or choose to keep/remove the current one.')
        return
      }
    } else if (pinMode === 'remove') {
      newAdminPin = ''
    }

    setSaving(true)
    try {
      const info = await store.upsertSession({
        id: sid,
        title: title.trim() || sid,
        teams: teams.map(cleanDisplayName),
        adminPin: currentPin || null,
        newAdminPin: newAdminPin ?? null,
      })
      onSaved(info, newAdminPin)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      {!isEdit && (
        <form
          className="card inline-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (openId.trim()) window.location.href = `?admin=1&session=${encodeURIComponent(openId.trim())}`
          }}
        >
          <label htmlFor="openId">Open an existing session</label>
          <div className="row">
            <input id="openId" placeholder="session id" value={openId} onChange={(e) => setOpenId(e.target.value)} />
            <button className="btn secondary" type="submit">
              Open
            </button>
          </div>
        </form>
      )}

      <form className="card" onSubmit={save}>
        <h2>{isEdit ? 'Edit session' : 'Create a session'}</h2>

        <label htmlFor="title">Session title</label>
        <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Friday Team Building" />

        <label htmlFor="sid">Session ID (used in the QR link)</label>
        <input
          id="sid"
          value={id}
          onChange={(e) => setId(e.target.value)}
          disabled={isEdit}
          placeholder="e.g. friday-games"
        />

        <div className="label-row">
          <label>Teams ({teams.filter((t) => cleanDisplayName(t)).length})</label>
          <button
            type="button"
            className="btn small secondary"
            onClick={() => setTeams((t) => [...t, `Team ${t.length + 1}`])}
          >
            + Add team
          </button>
        </div>
        <ul className="team-editor">
          {teams.map((t, i) => (
            <li key={i}>
              <span className="dot" style={{ background: teamColor(i) }} />
              <input
                value={t}
                onChange={(e) => updateTeam(i, e.target.value)}
                aria-label={`Team ${i + 1} name`}
                placeholder={`Team ${i + 1}`}
              />
              <button
                type="button"
                className="btn icon danger"
                aria-label={`Remove team ${i + 1}`}
                disabled={teams.length <= 2}
                onClick={() => setTeams((arr) => arr.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
        {isEdit && <p className="hint">Renaming teams doesn't move people already assigned; use “Reset” for a fresh draw.</p>}

        <label>Admin PIN (optional)</label>
        {isEdit && existing?.has_pin && (
          <div className="segmented">
            {(['keep', 'set', 'remove'] as const).map((m) => (
              <button key={m} type="button" className={pinMode === m ? 'active' : ''} onClick={() => setPinMode(m)}>
                {m === 'keep' ? 'Keep current' : m === 'set' ? 'Change' : 'Remove'}
              </button>
            ))}
          </div>
        )}
        {pinMode === 'set' && (
          <input
            type="password"
            value={newPin}
            onChange={(e) => setNewPin(e.target.value)}
            placeholder={isEdit ? 'New PIN' : 'Leave empty for no PIN'}
            autoComplete="new-password"
          />
        )}
        <p className="hint">If a PIN is set, admin changes, the breakdown and resets require it.</p>

        {error && <p className="error">{error}</p>}

        <div className="row end">
          {onCancel && (
            <button type="button" className="btn secondary" onClick={onCancel}>
              Cancel
            </button>
          )}
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create session'}
          </button>
        </div>
      </form>
    </>
  )
}

/* ------------------------------------------------------------------ */

function Dashboard({
  session,
  details,
  pin,
  onEdit,
  onRefresh,
  onNew,
  onReset,
}: {
  session: SessionInfo
  details: SessionDetails | null
  pin: string
  onEdit: () => void
  onRefresh: () => void
  onNew: () => void
  onReset: () => Promise<void>
}) {
  void pin
  const url = joinUrl(session.id)
  const [qr, setQr] = useState<string>('')
  const [bigQr, setBigQr] = useState<string>('')
  const [projector, setProjector] = useState(false)
  const [copied, setCopied] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const projectorRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    QRCode.toDataURL(url, { width: 480, margin: 2, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(''))
    QRCode.toDataURL(url, { width: 1400, margin: 2, errorCorrectionLevel: 'M' }).then(setBigQr).catch(() => setBigQr(''))
  }, [url])

  const participants = details?.participants ?? []
  const groups = useMemo(() => {
    const map = new Map<string, string[]>()
    session.teams.forEach((t) => map.set(t, []))
    participants.forEach((p) => {
      if (!map.has(p.team_name)) map.set(p.team_name, [])
      map.get(p.team_name)!.push(p.display_name)
    })
    return [...map.entries()]
  }, [participants, session.teams])

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = url
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  function exportCsv() {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`
    const rows = [['Team', 'Name', 'Joined at']]
    for (const [team, names] of groups) {
      for (const n of names) {
        const p = participants.find((x) => x.display_name === n && x.team_name === team)
        rows.push([team, n, p?.created_at ?? ''])
      }
    }
    const csv = '\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\r\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${session.id}-teams.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  async function goFullscreen() {
    setProjector(true)
    try {
      await projectorRef.current?.requestFullscreen?.()
    } catch {
      /* fullscreen may be blocked; the overlay still fills the window */
    }
  }

  useEffect(() => {
    if (!projector) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeProjector()
    }
    const onFs = () => {
      if (!document.fullscreenElement) setProjector(false)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('fullscreenchange', onFs)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('fullscreenchange', onFs)
    }
  }, [projector])

  function closeProjector() {
    setProjector(false)
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
  }

  return (
    <>
      <section className="card session-head">
        <div>
          <h2>{session.title}</h2>
          <p className="muted">
            Session ID: <code>{session.id}</code> · {session.teams.length} teams · {participants.length} participants
            {session.has_pin ? ' · 🔒 PIN protected' : ''}
          </p>
        </div>
        <div className="row wrap">
          <button className="btn secondary small" onClick={onEdit}>
            ✏️ Edit
          </button>
          <button className="btn secondary small" onClick={onNew}>
            ＋ New session
          </button>
        </div>
      </section>

      <section className="card qr-card">
        <h3>Scan to join</h3>
        {qr ? <img className="qr" src={qr} alt={`QR code for ${url}`} /> : <div className="qr placeholder" />}
        <a className="join-url" href={url} target="_blank" rel="noreferrer">
          {url}
        </a>
        <div className="row wrap center-row">
          <button className="btn primary" onClick={copyUrl}>
            {copied ? '✓ Copied!' : '🔗 Copy Join URL'}
          </button>
          <button className="btn secondary" onClick={goFullscreen}>
            📽️ Projector / Full-Screen QR
          </button>
          {qr && (
            <a className="btn secondary" href={qr} download={`${session.id}-qr.png`}>
              ⬇️ Download QR
            </a>
          )}
        </div>
      </section>

      <section className="breakdown">
        <div className="label-row">
          <h3>Teams breakdown</h3>
          <div className="row wrap">
            <button className="btn secondary small" onClick={onRefresh}>
              ↻ Refresh
            </button>
            <button className="btn secondary small" onClick={exportCsv} disabled={!participants.length}>
              ⬇️ Export CSV
            </button>
            <button className="btn danger small" onClick={() => setConfirmReset(true)}>
              Reset All Assignments
            </button>
          </div>
        </div>
        {err && <p className="error">{err}</p>}
        <div className="team-grid">
          {groups.map(([team, names], i) => (
            <article className="team-card" key={team} style={{ ['--team-color' as string]: teamColor(i) }}>
              <header>
                <span className="team-title">{team}</span>
                <span className="count">{names.length}</span>
              </header>
              {names.length ? (
                <ol>
                  {names.map((n, j) => (
                    <li key={j}>{n}</li>
                  ))}
                </ol>
              ) : (
                <p className="muted small">No members yet</p>
              )}
            </article>
          ))}
        </div>
      </section>

      {confirmReset && (
        <div className="modal-backdrop" onClick={() => setConfirmReset(false)}>
          <div className="card modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <h3>Reset all assignments?</h3>
            <p>
              This removes all {participants.length} participants from “{session.title}”. Everyone will be able to spin
              again. This cannot be undone.
            </p>
            <div className="row end">
              <button className="btn secondary" onClick={() => setConfirmReset(false)}>
                Cancel
              </button>
              <button
                className="btn danger"
                disabled={resetting}
                onClick={async () => {
                  setResetting(true)
                  setErr(null)
                  try {
                    await onReset()
                    setConfirmReset(false)
                  } catch (e) {
                    setErr((e as Error).message)
                  } finally {
                    setResetting(false)
                  }
                }}
              >
                {resetting ? 'Resetting…' : 'Yes, reset'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div
        ref={projectorRef}
        className={`projector ${projector ? 'open' : ''}`}
        onClick={closeProjector}
        aria-hidden={!projector}
      >
        {projector && (
          <>
            <h2>{session.title}</h2>
            <p>Scan with your phone camera to join 📱</p>
            {bigQr && <img src={bigQr} alt="Join QR code" />}
            <code>{url}</code>
            <button className="btn secondary" onClick={closeProjector}>
              ✕ Close (Esc)
            </button>
          </>
        )}
      </div>
    </>
  )
}
