import type { PrescriptionSet, ProgramInput, PrescriptionInput, StagedRule } from './api'

function stagedRule(
  stages: StagedRule['stages'],
  incrementKg: number,
  opts: Partial<StagedRule> = {},
): StagedRule {
  return {
    stages,
    increment_kg: incrementKg,
    start_pct_1rm: opts.start_pct_1rm ?? null,
    start_weight_kg: opts.start_weight_kg ?? null,
    reset: opts.reset ?? 'restart',
    reset_add_kg: opts.reset_add_kg ?? null,
    amrap_target_reps: opts.amrap_target_reps ?? null,
    fail_deload_pct: opts.fail_deload_pct ?? null,
  }
}

function gzclpT1(exercise: string, incrementKg: number): PrescriptionInput {
  return {
    exercise,
    progression_type: 'staged',
    sets_count: 5,
    rep_min: 3,
    set_type: 'amrap',
    rest_sec: 240,
    staged_rule: stagedRule(
      [
        { sets: 5, reps: 3, amrap: true },
        { sets: 6, reps: 2, amrap: true },
        { sets: 10, reps: 1, amrap: true },
      ],
      incrementKg,
      { start_pct_1rm: 0.85, reset: 'restart' },
    ),
    notes: 'T1: add weight after a successful session; a miss moves to the next stage at the same weight.',
  }
}

function gzclpT2(exercise: string, incrementKg: number): PrescriptionInput {
  return {
    exercise,
    progression_type: 'staged',
    sets_count: 3,
    rep_min: 10,
    set_type: 'working',
    rest_sec: 180,
    staged_rule: stagedRule(
      [
        { sets: 3, reps: 10 },
        { sets: 3, reps: 8 },
        { sets: 3, reps: 6 },
      ],
      incrementKg,
      { start_pct_1rm: 0.65, reset: 'add', reset_add_kg: incrementKg === 5 ? 10 : 7.5 },
    ),
    notes: 'T2: add weight every successful session; a miss drops to 3×8 then 3×6 at the same weight.',
  }
}

function gzclpT3(exercise: string): PrescriptionInput {
  return {
    exercise,
    sets_count: 3,
    rep_min: 15,
    set_type: 'amrap',
    progression_type: 'linear',
    amrap_rule: {
      mode: 'load',
      tiers: [
        { min_reps: 0, increment_kg: 0 },
        { min_reps: 25, increment_kg: 2.5 },
      ],
    },
    rest_sec: 90,
    notes: 'T3: same weight until the last AMRAP set reaches 25 reps, then add the smallest increment.',
  }
}

const gzclp: ProgramInput = {
  name: 'GZCLP (3–4 days)',
  description: 'Cody Lefever’s linear progression: T1 5×3+ → 6×2+ → 10×1+, T2 3×10 → 3×8 → 3×6, and T3 3×15+ accessories. Repeats the four workouts continuously; start T1 at 85% and T2 at 65% of each lift’s training max.',
  repeat: true,
  weeks: [
    {
      days: [
        {
          title: 'A1 · Squat T1 / Bench T2',
          prescriptions: [gzclpT1('Squat (Barbell)', 5), gzclpT2('Bench Press (Barbell)', 2.5), gzclpT3('Lat Pulldown')],
        },
        {
          title: 'B1 · Overhead Press T1 / Deadlift T2',
          prescriptions: [gzclpT1('Overhead Press', 2.5), gzclpT2('Deadlift (Barbell)', 5), gzclpT3('Bent Over Row')],
        },
        {
          title: 'A2 · Bench T1 / Squat T2',
          prescriptions: [gzclpT1('Bench Press (Barbell)', 2.5), gzclpT2('Squat (Barbell)', 5), gzclpT3('Lat Pulldown')],
        },
        {
          title: 'B2 · Deadlift T1 / Overhead Press T2',
          prescriptions: [gzclpT1('Deadlift (Barbell)', 5), gzclpT2('Overhead Press', 2.5), gzclpT3('Bent Over Row')],
        },
      ],
    },
  ],
}

function linear5x5(exercise: string, incrementKg: number, sets = 5): PrescriptionInput {
  return {
    exercise,
    sets_count: sets,
    rep_min: 5,
    progression_type: 'linear',
    increment_kg: incrementKg,
    rest_sec: 240,
  }
}

const fiveByFive: ProgramInput = {
  name: 'Stronglifts 5×5',
  description: 'Classic alternating A/B full-body linear progression: five sets of five on the main lifts, adding weight every session you complete all reps (squat/deadlift 5 kg, bench/overhead press 2.5 kg). Repeats A and B continuously.',
  repeat: true,
  weeks: [
    {
      days: [
        {
          title: 'Workout A',
          prescriptions: [
            linear5x5('Squat (Barbell)', 5),
            linear5x5('Bench Press (Barbell)', 2.5),
            linear5x5('Bent Over Row', 2.5),
          ],
        },
        {
          title: 'Workout B',
          prescriptions: [
            linear5x5('Squat (Barbell)', 5),
            linear5x5('Overhead Press', 2.5),
            linear5x5('Deadlift (Barbell)', 5, 1),
          ],
        },
      ],
    },
  ],
}

function pctSet(reps: number, pct: number, amrap = false): PrescriptionSet {
  return {
    rep_min: reps,
    set_type: amrap ? 'amrap' : 'working',
    progression_type: 'pct_1rm',
    target_pct_1rm: pct,
  }
}

function main551(exercise: string, week: 1 | 2 | 3 | 4, incrementKg: number): PrescriptionInput {
  const waves = {
    1: [
      [5, 0.65, false],
      [5, 0.75, false],
      [5, 0.85, true],
    ],
    2: [
      [3, 0.7, false],
      [3, 0.8, false],
      [3, 0.9, true],
    ],
    3: [
      [5, 0.75, false],
      [3, 0.85, false],
      [1, 0.95, true],
    ],
    4: [
      [5, 0.4, false],
      [5, 0.5, false],
      [5, 0.6, false],
    ],
  } as const
  const sets = waves[week].map(([reps, pct, amrap]) => pctSet(reps, pct, amrap))
  const lastWeek = week === 3
  return {
    exercise,
    sets,
    rest_sec: 240,
    amrap_rule: lastWeek ? { mode: 'tm', tiers: [{ min_reps: 0, increment_kg: incrementKg }] } : null,
    notes: week === 4 ? 'Deload week: keep it light.' : 'Main lift: last set is AMRAP; week 3 raises the training max for the next cycle.',
  }
}

function accessory(name: string, min: number, max: number): PrescriptionInput {
  return {
    exercise: name,
    sets_count: 3,
    rep_min: min,
    rep_max: max,
    progression_type: 'double',
    increment_kg: 2.5,
    double_trigger: 'all',
    rest_sec: 90,
  }
}

const fiveThreeOneDays = [
  { day: 'Squat day', main: 'Squat (Barbell)', inc: 5, accessory: ['Romanian Deadlift', 8, 12] as const },
  { day: 'Bench day', main: 'Bench Press (Barbell)', inc: 2.5, accessory: ['Bent Over Row', 8, 12] as const },
  { day: 'Deadlift day', main: 'Deadlift (Barbell)', inc: 5, accessory: ['Lat Pulldown', 10, 15] as const },
  { day: 'Overhead Press day', main: 'Overhead Press', inc: 2.5, accessory: ['Face Pull', 12, 15] as const },
]

const fiveThreeOne: ProgramInput = {
  name: '5/3/1 (classic)',
  description: 'Jim Wendler’s four-week 5/3/1 cycle at 65/75/85%, 70/80/90%, 75/85/95% and a 40/50/60% deload, with AMRAP final sets. The week-3 AMRAP raises each lift’s training max before the cycle repeats. Set training maxes before starting.',
  repeat: true,
  weeks: [1, 2, 3, 4].map((week) => ({
    days: fiveThreeOneDays.map((d) => ({
      title: `${week === 1 ? '5s' : week === 2 ? '3s' : week === 3 ? '5/3/1' : 'Deload'} · ${d.day}`,
      prescriptions: [
        main551(d.main, week as 1 | 2 | 3 | 4, d.inc),
        accessory(d.accessory[0], d.accessory[1], d.accessory[2]),
      ],
    })),
  })),
}

function doubleAccessory(name: string, min: number, max: number, inc = 2.5): PrescriptionInput {
  return {
    exercise: name,
    sets_count: 3,
    rep_min: min,
    rep_max: max,
    progression_type: 'double',
    increment_kg: inc,
    double_trigger: 'all',
    rest_sec: 120,
  }
}

const fullBody: ProgramInput = {
  name: 'Full Body 3-day',
  description: 'Three rotating full-body sessions covering squat, hinge, push and pull every week. Main lifts use linear progression; accessories use double progression. Repeats continuously.',
  repeat: true,
  weeks: [
    {
      days: [
        {
          title: 'Day A · Squat / Bench',
          prescriptions: [
            linear5x5('Squat (Barbell)', 5, 3),
            linear5x5('Bench Press (Barbell)', 2.5, 3),
            doubleAccessory('Bent Over Row', 8, 12),
          ],
        },
        {
          title: 'Day B · Deadlift / Press',
          prescriptions: [
            linear5x5('Deadlift (Barbell)', 5, 3),
            linear5x5('Overhead Press', 2.5, 3),
            doubleAccessory('Lat Pulldown', 10, 15),
          ],
        },
        {
          title: 'Day C · Front Squat / Incline',
          prescriptions: [
            doubleAccessory('Front Squat', 8, 12, 2.5),
            doubleAccessory('Incline Bench Press', 8, 12, 2.5),
            doubleAccessory('Romanian Deadlift', 8, 12, 2.5),
          ],
        },
      ],
    },
  ],
}

export interface ProgramTemplate {
  id: string
  name: string
  description: string
  body: ProgramInput
}

export const PROGRAM_TEMPLATES: ProgramTemplate[] = [
  {
    id: 'gzclp',
    name: gzclp.name,
    description: gzclp.description ?? '',
    body: gzclp,
  },
  {
    id: 'stronglifts-5x5',
    name: fiveByFive.name,
    description: fiveByFive.description ?? '',
    body: fiveByFive,
  },
  {
    id: '531',
    name: fiveThreeOne.name,
    description: fiveThreeOne.description ?? '',
    body: fiveThreeOne,
  },
  {
    id: 'full-body',
    name: fullBody.name,
    description: fullBody.description ?? '',
    body: fullBody,
  },
]
