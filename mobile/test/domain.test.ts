/// <reference types="node" />
/** Replays backend-generated cases (test/gen_parity.py) against the TypeScript port. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { brzycki, pyRound } from '../src/lib/domain/config'
import { dots, estimate1rm, estimateSeries } from '../src/lib/domain/estimate'
import * as p from '../src/lib/domain/progression'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cases: Record<string, any[]> = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'parity.json'), 'utf8'))

const close = (a: number | null, b: number | null, msg: string) => {
  if (a == null || b == null) return assert.equal(a, b, msg)
  assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`)
}

test('pyRound', () => {
  for (const c of cases.round) close(pyRound(c.x, c.nd), c.out, `round(${c.x}, ${c.nd})`)
})

test('brzycki', () => {
  for (const c of cases.brzycki) close(brzycki(c.w, c.r), c.out, `brzycki(${c.w}, ${c.r})`)
})

test('roundStep / repLabel / targets', () => {
  for (const c of cases.round_step) close(p.roundStep(c.w, c.s), c.out, `round_step(${c.w}, ${c.s})`)
  for (const c of cases.rep_label) assert.equal(p.repLabel(c.lo, c.hi, c.a), c.out)
  for (const c of cases.effort_target)
    close(p.effortTarget(c.e1, c.reps, c.s, { rpe: c.rpe, rir: c.rir }), c.out, `effort ${JSON.stringify(c)}`)
  for (const c of cases.pct_target) close(p.pctTarget(c.tm, c.pct, c.s), c.out, `pct ${JSON.stringify(c)}`)
})

test('linear / double / amrap', () => {
  for (const c of cases.linear) {
    const [w, why] = p.linear(c.last, c.sc, c.rmin, c.inc, c.s)
    close(w, c.out[0], `linear ${JSON.stringify(c)}`)
    assert.equal(why, c.out[1])
  }
  for (const c of cases.double) {
    const [w, why] = p.double(c.last, c.sc, c.rmin, c.rmax, c.inc, c.s, c.t)
    close(w, c.out[0], `double ${JSON.stringify(c)}`)
    assert.equal(why, c.out[1])
  }
  for (const c of cases.amrap_load) {
    const [w, why] = p.amrapLoad(c.load, c.ar, c.tiers, c.s)
    close(w, c.out[0], `amrap ${JSON.stringify(c)}`)
    assert.equal(why, c.out[1])
  }
})

test('staged progression', () => {
  for (const c of cases.staged_advance) {
    const out = p.stagedAdvance(c.rule, c.idx, c.weight, c.cycle, c.logged, c.tm, c.step)
    close(out[0], c.out[0], `staged idx ${JSON.stringify(c)}`)
    close(out[1], c.out[1], `staged weight ${JSON.stringify(c)}`)
    close(out[2], c.out[2], `staged cycle ${JSON.stringify(c)}`)
    assert.equal(out[3], c.out[3], `staged outcome ${JSON.stringify(c)}`)
    assert.equal(out[4], c.out[4], `staged message ${JSON.stringify(c)}`)
  }
})

test('estimate / dots', () => {
  for (const c of cases.estimate) {
    close(estimate1rm(c.sets, c.as_of), c.out, `estimate as of ${c.as_of}`)
    assert.deepEqual(estimateSeries(c.sets), c.series)
  }
  for (const c of cases.dots) close(dots(c.t, c.bw, c.sex), c.out, `dots ${JSON.stringify(c)}`)
})
