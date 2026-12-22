/**
 * Data layer. Uses Supabase when VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
 * are set at build time; otherwise falls back to a localStorage-backed
 * implementation with the same shuffled-bag round-robin and unique-name rules.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import {
  assignInBag,
  cleanDisplayName,
  normalizeName,
  type AssignmentResult,
  type BagParticipant,
} from './assignment'

export type { AssignmentResult }

export interface SessionInfo {
  id: string
  title: string
  teams: string[]
  has_pin: boolean
}

export interface Participant extends BagParticipant {
  created_at?: string
}

export interface SessionDetails extends SessionInfo {
  participants: Participant[]
}

export interface UpsertSessionInput {
  id: string
  title: string
  teams: string[]
  /** Current PIN, required when the existing session is PIN-protected. */
  adminPin?: string | null
  /** undefined = keep existing PIN, '' = remove PIN, otherwise set this PIN. */
  newAdminPin?: string | null
}

export type StoreMode = 'supabase' | 'local'

export interface Store {
  mode: StoreMode
  getSession(sessionId: string): Promise<SessionInfo | null>
  assignTeam(sessionId: string, displayName: string): Promise<AssignmentResult>
  lookupParticipant(sessionId: string, name: string): Promise<Participant | null>
  getSessionDetails(sessionId: string, adminPin?: string | null): Promise<SessionDetails>
  upsertSession(input: UpsertSessionInput): Promise<SessionInfo>
  resetSession(sessionId: string, adminPin?: string | null): Promise<void>
  /** Subscribe to participant changes; returns an unsubscribe function. */
  subscribe(sessionId: string, onChange: () => void): () => void
}

export class StoreError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const FRIENDLY: Record<string, string> = {
  SESSION_NOT_FOUND: 'This session does not exist. Ask the organizer for the correct QR code.',
  NAME_REQUIRED: 'Please enter your name.',
  NAME_TOO_LONG: 'That name is too long (max 80 characters).',
  NO_TEAMS: 'This session has no teams configured yet.',
  INVALID_ADMIN_PIN: 'Incorrect admin PIN.',
  INVALID_SESSION_ID: 'Session ID may only contain letters, numbers, "-" and "_" (max 64).',
  INVALID_TEAMS: 'Team list is invalid.',
  NEED_TWO_TEAMS: 'Please add at least 2 teams.',
  DUPLICATE_TEAM_NAMES: 'Team names must be unique.',
}

function toStoreError(err: unknown): StoreError {
  const msg = (err as { message?: string })?.message ?? String(err)
  for (const code of Object.keys(FRIENDLY)) {
    if (msg.includes(code)) return new StoreError(code, FRIENDLY[code])
  }
  return new StoreError('UNKNOWN', msg || 'Something went wrong.')
}

export function validateSessionId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(id)
}

export function cleanTeams(teams: string[]): string[] {
  return teams.map((t) => cleanDisplayName(t)).filter(Boolean)
}

export function validateTeams(teams: string[]): string | null {
  const clean = cleanTeams(teams)
  if (clean.length < 2) return FRIENDLY.NEED_TWO_TEAMS
  const lower = new Set(clean.map((t) => t.toLowerCase()))
  if (lower.size !== clean.length) return FRIENDLY.DUPLICATE_TEAM_NAMES
  return null
}

/* ------------------------------------------------------------------ */
/* Supabase implementation                                             */
/* ------------------------------------------------------------------ */

class SupabaseStore implements Store {
  mode: StoreMode = 'supabase'
  private client: SupabaseClient

  constructor(url: string, key: string) {
    this.client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  }

  async getSession(sessionId: string): Promise<SessionInfo | null> {
    const { data, error } = await this.client.rpc('get_session_public', { p_session_id: sessionId })
    if (error) throw toStoreError(error)
    return (data as SessionInfo | null) ?? null
  }

  async assignTeam(sessionId: string, displayName: string): Promise<AssignmentResult> {
    const { data, error } = await this.client.rpc('assign_team', {
      p_session_id: sessionId,
      p_display_name: displayName,
    })
    if (error) throw toStoreError(error)
    return data as AssignmentResult
  }

  async lookupParticipant(sessionId: string, name: string): Promise<Participant | null> {
    const { data, error } = await this.client.rpc('lookup_participant', {
      p_session_id: sessionId,
      p_display_name: name,
    })
    if (error) throw toStoreError(error)
    return (data as Participant | null) ?? null
  }

  async getSessionDetails(sessionId: string, adminPin?: string | null): Promise<SessionDetails> {
    const { data, error } = await this.client.rpc('get_session_details', {
      p_session_id: sessionId,
      p_admin_pin: adminPin ?? null,
    })
    if (error) throw toStoreError(error)
    if (!data) throw new StoreError('SESSION_NOT_FOUND', FRIENDLY.SESSION_NOT_FOUND)
    return data as SessionDetails
  }

  async upsertSession(input: UpsertSessionInput): Promise<SessionInfo> {
    const { data, error } = await this.client.rpc('upsert_session', {
      p_session_id: input.id,
      p_title: input.title,
      p_teams: cleanTeams(input.teams),
      p_admin_pin: input.adminPin ?? null,
      p_new_admin_pin: input.newAdminPin === undefined ? null : input.newAdminPin,
    })
    if (error) throw toStoreError(error)
    return data as SessionInfo
  }

  async resetSession(sessionId: string, adminPin?: string | null): Promise<void> {
    const { error } = await this.client.rpc('reset_session_participants', {
      p_session_id: sessionId,
      p_admin_pin: adminPin ?? null,
    })
    if (error) throw toStoreError(error)
  }

  subscribe(sessionId: string, onChange: () => void): () => void {
    const channel = this.client
      .channel(`participants:${sessionId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'participants', filter: `session_id=eq.${sessionId}` },
        () => onChange(),
      )
      .subscribe()
    return () => {
      void this.client.removeChannel(channel)
    }
  }
}

/* ------------------------------------------------------------------ */
/* localStorage implementation (Local Demo Mode)                       */
/* ------------------------------------------------------------------ */

interface LocalSession {
  id: string
  title: string
  teams: string[]
  bag: string[]
  admin_pin: string | null
  created_at: string
  participants: Participant[]
}

const LOCAL_DB_KEY = 'team_splitter_local_db_v1'
export const LOCAL_CHANGE_EVENT = 'team-splitter-local-change'

function readDb(): Record<string, LocalSession> {
  try {
    const raw = localStorage.getItem(LOCAL_DB_KEY)
    return raw ? (JSON.parse(raw) as Record<string, LocalSession>) : {}
  } catch {
    return {}
  }
}

function writeDb(db: Record<string, LocalSession>) {
  localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(db))
  window.dispatchEvent(new CustomEvent(LOCAL_CHANGE_EVENT))
}

/** Serialize read-modify-write across tabs when the Web Locks API is available. */
async function withLock<T>(fn: () => T): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request('team_splitter_local_db', () => fn())
  }
  return fn()
}

function publicInfo(s: LocalSession): SessionInfo {
  return { id: s.id, title: s.title, teams: s.teams, has_pin: !!s.admin_pin }
}

function checkPin(s: LocalSession, pin?: string | null) {
  if (s.admin_pin && (pin ?? '') !== s.admin_pin) {
    throw new StoreError('INVALID_ADMIN_PIN', FRIENDLY.INVALID_ADMIN_PIN)
  }
}

class LocalStore implements Store {
  mode: StoreMode = 'local'

  async getSession(sessionId: string): Promise<SessionInfo | null> {
    const s = readDb()[sessionId]
    return s ? publicInfo(s) : null
  }

  async assignTeam(sessionId: string, displayName: string): Promise<AssignmentResult> {
    return withLock(() => {
      const db = readDb()
      const s = db[sessionId]
      if (!s) throw new StoreError('SESSION_NOT_FOUND', FRIENDLY.SESSION_NOT_FOUND)
      if (!normalizeName(displayName)) throw new StoreError('NAME_REQUIRED', FRIENDLY.NAME_REQUIRED)
      if (cleanDisplayName(displayName).length > 80)
        throw new StoreError('NAME_TOO_LONG', FRIENDLY.NAME_TOO_LONG)
      let out
      try {
        out = assignInBag({ teams: s.teams, bag: s.bag, participants: s.participants }, displayName)
      } catch (e) {
        throw toStoreError(e)
      }
      if (!out.result.already_assigned) {
        const last = out.state.participants[out.state.participants.length - 1]
        db[sessionId] = {
          ...s,
          bag: out.state.bag,
          participants: [
            ...s.participants,
            { ...last, created_at: new Date().toISOString() },
          ],
        }
        writeDb(db)
      }
      return out.result
    })
  }

  async lookupParticipant(sessionId: string, name: string): Promise<Participant | null> {
    const s = readDb()[sessionId]
    if (!s) return null
    const n = normalizeName(name)
    return s.participants.find((p) => p.normalized_name === n) ?? null
  }

  async getSessionDetails(sessionId: string, adminPin?: string | null): Promise<SessionDetails> {
    const s = readDb()[sessionId]
    if (!s) throw new StoreError('SESSION_NOT_FOUND', FRIENDLY.SESSION_NOT_FOUND)
    checkPin(s, adminPin)
    return { ...publicInfo(s), participants: s.participants }
  }

  async upsertSession(input: UpsertSessionInput): Promise<SessionInfo> {
    return withLock(() => {
      const id = input.id.trim()
      if (!validateSessionId(id)) throw new StoreError('INVALID_SESSION_ID', FRIENDLY.INVALID_SESSION_ID)
      const teams = cleanTeams(input.teams)
      const teamErr = validateTeams(teams)
      if (teamErr) throw new StoreError('INVALID_TEAMS', teamErr)

      const db = readDb()
      const existing = db[id]
      if (existing) {
        checkPin(existing, input.adminPin)
        const sameTeams = JSON.stringify(existing.teams) === JSON.stringify(teams)
        let pin = existing.admin_pin
        if (input.newAdminPin !== undefined && input.newAdminPin !== null) {
          pin = input.newAdminPin.trim() || null
        }
        db[id] = {
          ...existing,
          title: input.title.trim() || id,
          teams,
          bag: sameTeams ? existing.bag : [],
          admin_pin: pin,
        }
      } else {
        db[id] = {
          id,
          title: input.title.trim() || id,
          teams,
          bag: [],
          admin_pin: input.newAdminPin?.trim() || null,
          participants: [],
          created_at: new Date().toISOString(),
        }
      }
      writeDb(db)
      return publicInfo(db[id])
    })
  }

  async resetSession(sessionId: string, adminPin?: string | null): Promise<void> {
    return withLock(() => {
      const db = readDb()
      const s = db[sessionId]
      if (!s) throw new StoreError('SESSION_NOT_FOUND', FRIENDLY.SESSION_NOT_FOUND)
      checkPin(s, adminPin)
      db[sessionId] = { ...s, participants: [], bag: [] }
      writeDb(db)
    })
  }

  subscribe(_sessionId: string, onChange: () => void): () => void {
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOCAL_DB_KEY) onChange()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener(LOCAL_CHANGE_EVENT, onChange)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(LOCAL_CHANGE_EVENT, onChange)
    }
  }
}

/* ------------------------------------------------------------------ */

const url = import.meta.env.VITE_SUPABASE_URL?.trim()
const key = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim()

export const store: Store = url && key ? new SupabaseStore(url, key) : new LocalStore()

/* ------------------------------------------------------------------ */
/* Participant refresh protection (per-session localStorage record)     */
/* ------------------------------------------------------------------ */

export interface SavedAssignment {
  sessionId: string
  displayName: string
  normalizedName: string
  teamName: string
}

export const savedKey = (sessionId: string) => `team_splitter_v1_${sessionId}`

export function readSavedAssignment(sessionId: string): SavedAssignment | null {
  try {
    const raw = localStorage.getItem(savedKey(sessionId))
    if (!raw) return null
    const v = JSON.parse(raw) as SavedAssignment
    return v && v.sessionId === sessionId && v.displayName && v.teamName ? v : null
  } catch {
    return null
  }
}

export function writeSavedAssignment(a: SavedAssignment) {
  try {
    localStorage.setItem(savedKey(a.sessionId), JSON.stringify(a))
  } catch {
    /* storage may be unavailable (private mode); ignore */
  }
}

export function clearSavedAssignment(sessionId: string) {
  try {
    localStorage.removeItem(savedKey(sessionId))
  } catch {
    /* ignore */
  }
}
