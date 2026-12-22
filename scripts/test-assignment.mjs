// Node test for the shuffled-bag round-robin and unique-name logic used by Local Demo Mode.
// Run: npm test
import assert from 'node:assert/strict'
import { assignInBag, normalizeName } from '../src/lib/assignment.ts'

function fresh(teams) {
  return { teams, bag: [], participants: [] }
}

function counts(state) {
  const c = Object.fromEntries(state.teams.map((t) => [t, 0]))
  for (const p of state.participants) c[p.team_name] = (c[p.team_name] ?? 0) + 1
  return c
}

function maxDiff(c) {
  const v = Object.values(c)
  return Math.max(...v) - Math.min(...v)
}

// 1) 40 participants across 4 teams -> exactly 10 each, never off by more than 1 at any step
{
  const teams = ['Red', 'Blue', 'Green', 'Gold']
  let state = fresh(teams)
  for (let i = 1; i <= 40; i++) {
    const out = assignInBag(state, `Person ${i}`)
    assert.equal(out.result.already_assigned, false)
    assert.ok(teams.includes(out.result.team_name))
    state = out.state
    assert.ok(maxDiff(counts(state)) <= 1, `imbalance after ${i} assignments`)
  }
  assert.deepEqual(counts(state), { Red: 10, Blue: 10, Green: 10, Gold: 10 })
  console.log('PASS 40 participants / 4 teams ->', counts(state))
}

// 2) Various team counts and participant counts stay balanced at every step, repeated random runs
{
  for (const k of [2, 3, 4, 5, 7, 10]) {
    for (let run = 0; run < 50; run++) {
      const teams = Array.from({ length: k }, (_, i) => `T${i + 1}`)
      let state = fresh(teams)
      const total = 1 + Math.floor(Math.random() * 120)
      for (let i = 1; i <= total; i++) {
        state = assignInBag(state, `P${i}`).state
        assert.ok(maxDiff(counts(state)) <= 1)
      }
      const c = Object.values(counts(state))
      assert.equal(c.reduce((a, b) => a + b, 0), total)
    }
  }
  console.log('PASS balance holds for 2..10 teams across 300 random runs')
}

// 3) Shuffled order: assignment order is not a fixed Team1, Team2, ... sequence
{
  const teams = ['A', 'B', 'C', 'D']
  const sequences = new Set()
  for (let run = 0; run < 40; run++) {
    let state = fresh(teams)
    const seq = []
    for (let i = 1; i <= 4; i++) {
      const out = assignInBag(state, `P${i}`)
      seq.push(out.result.team_name)
      state = out.state
    }
    sequences.add(seq.join(''))
  }
  assert.ok(sequences.size > 1, 'first round should vary between runs')
  console.log(`PASS first-round order varies (${sequences.size} distinct orders in 40 runs)`)
}

// 4) Unique-name normalization and idempotency
{
  assert.equal(normalizeName('  Ahmad   NEIRAT '), 'ahmad neirat')
  assert.equal(normalizeName('\tAhmad\nNeirat'), 'ahmad neirat')
  assert.equal(normalizeName('   '), '')

  let state = fresh(['A', 'B', 'C'])
  const first = assignInBag(state, '  Sara   Ali ')
  state = first.state
  assert.equal(first.result.already_assigned, false)
  assert.equal(first.result.display_name, 'Sara Ali')

  for (const variant of ['Sara Ali', 'sara ali', 'SARA   ALI', '  Sara Ali  ']) {
    const again = assignInBag(state, variant)
    assert.equal(again.result.already_assigned, true, variant)
    assert.equal(again.result.team_name, first.result.team_name)
    assert.equal(again.result.display_name, 'Sara Ali')
    assert.deepEqual(again.state.bag, state.bag, 'bag must not change for existing names')
    assert.equal(again.state.participants.length, 1)
    state = again.state
  }

  // A different person with the same first name is a different participant
  const other = assignInBag(state, 'Sara Omar')
  assert.equal(other.result.already_assigned, false)
  state = other.state

  // Balance is preserved after duplicates: next assignments continue the bag
  for (let i = 0; i < 10; i++) state = assignInBag(state, `X${i}`).state
  assert.ok(maxDiff(counts(state)) <= 1)

  assert.throws(() => assignInBag(state, '   '), /name/i)
  console.log('PASS unique-name normalization + idempotency (bag untouched for repeats)')
}

console.log('\nAll tests passed.')
