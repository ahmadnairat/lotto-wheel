/**
 * Pure shuffled-bag round-robin logic.
 *
 * The "bag" holds the remaining teams for the current round. When it is empty
 * it is refilled with every team in random order; each assignment pops the
 * first team. This keeps team sizes within 1 of each other at every step,
 * while each individual spin still looks random.
 *
 * The same algorithm is implemented in SQL in supabase/schema.sql
 * (assign_team) so the local demo mode and Supabase behave identically.
 */

export interface AssignmentResult {
  team_name: string
  display_name: string
  already_assigned: boolean
}

export interface BagParticipant {
  display_name: string
  normalized_name: string
  team_name: string
}

/** Collapse whitespace and trim, keeping the original casing for display. */
export function cleanDisplayName(name: string): string {
  return (name ?? '').replace(/\s+/g, ' ').trim()
}

/** Same normalization as the SQL: lower(regexp_replace(btrim(name), '\s+', ' ', 'g')). */
export function normalizeName(name: string): string {
  return cleanDisplayName(name).toLowerCase()
}

export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = items.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export interface BagState {
  teams: string[]
  bag: string[]
  participants: BagParticipant[]
}

/**
 * Assign a team to a name, mutating nothing (returns new state).
 * Throws if the name is empty or the session has fewer than 2 teams.
 */
export function assignInBag(
  state: BagState,
  rawName: string,
  random: () => number = Math.random,
): { result: AssignmentResult; state: BagState } {
  const display = cleanDisplayName(rawName)
  const normalized = display.toLowerCase()
  if (!normalized) throw new Error('Please enter your name.')
  if (!Array.isArray(state.teams) || state.teams.length < 2) {
    throw new Error('This session has no teams configured.')
  }

  const existing = state.participants.find((p) => p.normalized_name === normalized)
  if (existing) {
    return {
      result: {
        team_name: existing.team_name,
        display_name: existing.display_name,
        already_assigned: true,
      },
      state,
    }
  }

  // Drop bag entries that no longer belong to the team list (e.g. after a rename).
  let bag = (state.bag ?? []).filter((t) => state.teams.includes(t))
  if (bag.length === 0) bag = shuffle(state.teams, random)

  const [team, ...rest] = bag
  const participant: BagParticipant = {
    display_name: display,
    normalized_name: normalized,
    team_name: team,
  }
  return {
    result: { team_name: team, display_name: display, already_assigned: false },
    state: { ...state, bag: rest, participants: [...state.participants, participant] },
  }
}
