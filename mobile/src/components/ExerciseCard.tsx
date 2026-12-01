import * as Haptics from 'expo-haptics'
import { useEffect, useState } from 'react'
import { ActionSheetIOS, Alert, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type { PreviousPerformance, Units } from '@/lib/api'
import { useApi } from '@/lib/auth'
import { fmtDate, fmtDuration, fmtWeight, parseNum } from '@/lib/format'
import { startRest } from '@/lib/timer'
import {
  REST_CHOICES,
  SET_TYPES,
  emptySet,
  moveExercise,
  updateExercise,
  updateSet,
  type DraftExercise,
  type DraftSet,
} from '@/lib/workout'
import { Card, T, colors, styles } from './ui'

const TYPE_LABEL = { working: '', amrap: 'AMRAP', dropset: 'DROP' } as const

const previousCache = new Map<string, PreviousPerformance | null>()

function usePrevious(name: string, excludeId: string) {
  const api = useApi()
  const key = name.toLowerCase()
  const [prev, setPrev] = useState(() => previousCache.get(key))
  useEffect(() => {
    if (previousCache.has(key)) return
    let alive = true
    api
      .previous(name, excludeId)
      .then((p) => {
        previousCache.set(key, p)
        if (alive) setPrev(p)
      })
      .catch(() => {}) // offline: no hint, not an error
    return () => {
      alive = false
    }
  }, [api, key, name, excludeId])
  return prev
}

function choose(title: string, options: string[], onPick: (i: number) => void) {
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions({ title, options: [...options, 'Cancel'], cancelButtonIndex: options.length }, (i) => {
      if (i < options.length) onPick(i)
    })
  } else {
    Alert.alert(title, undefined, [...options.map((o, i) => ({ text: o, onPress: () => onPick(i) })), { text: 'Cancel', style: 'cancel' as const }])
  }
}

export function ExerciseCard({ ex, units, workoutId, index, count }: { ex: DraftExercise; units: Units; workoutId: string; index: number; count: number }) {
  const prev = usePrevious(ex.name, workoutId)

  const menu = () => {
    const actions: [string, () => void][] = [
      [`Rest: ${fmtDuration(ex.restSec)}`, () =>
        choose('Rest between sets', REST_CHOICES.map(fmtDuration), (i) => updateExercise(ex.key, (e) => ({ ...e, restSec: REST_CHOICES[i] })))],
      [`Track ${ex.effort === 'rpe' ? 'RIR' : 'RPE'} instead`, () => updateExercise(ex.key, (e) => ({ ...e, effort: e.effort === 'rpe' ? 'rir' : 'rpe' }))],
      ...(index > 0 ? [['Move up', () => moveExercise(ex.key, -1)] as [string, () => void]] : []),
      ...(index < count - 1 ? [['Move down', () => moveExercise(ex.key, 1)] as [string, () => void]] : []),
      ['Remove exercise', () =>
        Alert.alert(`Remove ${ex.name}?`, undefined, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Remove', style: 'destructive', onPress: () => updateExercise(ex.key, () => null) },
        ])],
    ]
    choose(ex.name, actions.map((a) => a[0]), (i) => actions[i][1]())
  }

  const hint = (i: number) => prev?.sets[Math.min(i, prev.sets.length - 1)]
  const hasTargets = ex.sets.some((x) => x.targetReps != null || x.targetWeightKg != null)

  return (
    <Card>
      <View style={[styles.row, { justifyContent: 'space-between' }]}>
        <T style={[styles.h2, { flex: 1 }]}>{ex.name}</T>
        <Pressable onPress={menu} hitSlop={12} accessibilityLabel="Exercise options">
          <Text style={{ color: colors.accent, fontSize: 22 }}>⋯</Text>
        </Pressable>
      </View>
      {ex.targetNote && <T small style={{ color: colors.accent }}>{ex.targetNote}</T>}
      {prev && (
        <T small muted>
          Last ({fmtDate(prev.date)}):{' '}
          {prev.sets.map((s) => `${fmtWeight(s.weight_kg, units)}×${s.reps}${s.rpe != null ? `@${s.rpe}` : ''}`).join(', ')}
        </T>
      )}
      <View style={[styles.row, s.head]}>
        <Text style={[s.headText, s.colIdx]}>Set</Text>
        {hasTargets && <Text style={[s.headText, s.colTarget]}>Target</Text>}
        <Text style={[s.headText, s.colNum]}>{units}</Text>
        <Text style={[s.headText, s.colNum]}>Reps</Text>
        <Text style={[s.headText, s.colEffort]}>{ex.effort.toUpperCase()}</Text>
        <View style={s.colCheck} />
      </View>
      {ex.sets.map((set, i) => (
        <SetRow key={set.key} ex={ex} set={set} index={i} units={units} hint={hint(i)} showTarget={hasTargets} />
      ))}
      <Pressable
        onPress={() => updateExercise(ex.key, (e) => ({ ...e, sets: [...e.sets, emptySet(e.sets.at(-1))] }))}
        style={({ pressed }) => [s.addSet, pressed && { opacity: 0.6 }]}
      >
        <Text style={{ color: colors.accent, fontWeight: '600' }}>+ Add set</Text>
      </Pressable>
    </Card>
  )
}

/** Lowest rep count of a target like "8-12" or "5+". */
function targetRepCount(t: string | null | undefined): string {
  const m = t?.match(/^\d+/)
  return m ? m[0] : ''
}

function SetRow({ ex, set, index, units, hint, showTarget }: { ex: DraftExercise; set: DraftSet; index: number; units: Units; hint?: PreviousPerformance['sets'][number]; showTarget: boolean }) {
  const upd = (patch: Partial<DraftSet>) => updateSet(ex.key, set.key, (x) => ({ ...x, ...patch }))
  // Program targets win over last session's numbers as placeholders.
  const hintWeight = set.targetWeightKg != null ? fmtWeight(set.targetWeightKg, units) : hint ? fmtWeight(hint.weight_kg, units) : ''
  const hintReps = targetRepCount(set.targetReps) || (hint ? String(hint.reps) : '')
  const targetLabel = `${set.targetWeightKg != null ? `${fmtWeight(set.targetWeightKg, units)}×` : ''}${set.targetReps ?? ''}`
  const effortKey = ex.effort

  const toggle = () => {
    if (set.done) {
      upd({ done: false })
      return
    }
    const weight = set.weight || hintWeight
    const reps = set.reps || hintReps
    const w = parseNum(weight)
    const r = parseNum(reps)
    if (w == null || w < 0 || r == null || r < 1 || !Number.isInteger(r)) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
      return
    }
    upd({ weight, reps, done: true })
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    void startRest(ex.restSec)
  }

  const cycleType = () => upd({ type: SET_TYPES[(SET_TYPES.indexOf(set.type) + 1) % SET_TYPES.length] })
  const remove = () =>
    Alert.alert(`Delete set ${index + 1}?`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => updateSet(ex.key, set.key, () => null) },
    ])

  return (
    <View style={[styles.row, s.setRow, set.done && s.setDone]}>
      <Pressable onPress={cycleType} onLongPress={remove} style={s.colIdx} accessibilityHint="Tap to change set type, long press to delete">
        <Text style={s.idx}>{index + 1}</Text>
        {set.type !== 'working' && <Text style={s.tag}>{TYPE_LABEL[set.type]}</Text>}
      </Pressable>
      {showTarget && (
        <Text style={[s.colTarget, s.target]} numberOfLines={1} adjustsFontSizeToFit>
          {targetLabel || '–'}
        </Text>
      )}
      <TextInput
        style={[styles.input, s.cell, s.colNum]}
        value={set.weight}
        placeholder={hintWeight}
        placeholderTextColor={colors.muted}
        onChangeText={(weight) => upd({ weight })}
        keyboardType="decimal-pad"
        selectTextOnFocus
      />
      <TextInput
        style={[styles.input, s.cell, s.colNum]}
        value={set.reps}
        placeholder={hintReps}
        placeholderTextColor={colors.muted}
        onChangeText={(reps) => upd({ reps })}
        keyboardType="number-pad"
        selectTextOnFocus
      />
      <TextInput
        style={[styles.input, s.cell, s.colEffort]}
        value={set[effortKey]}
        placeholder="–"
        placeholderTextColor={colors.muted}
        onChangeText={(v) => upd({ [effortKey]: v })}
        keyboardType="decimal-pad"
        selectTextOnFocus
      />
      <Pressable
        onPress={toggle}
        style={[s.colCheck, s.check, set.done && { backgroundColor: colors.ok, borderColor: colors.ok }]}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: set.done }}
        hitSlop={6}
      >
        <Text style={{ color: set.done ? '#0b0d12' : colors.muted, fontWeight: '700' }}>✓</Text>
      </Pressable>
    </View>
  )
}

const s = StyleSheet.create({
  head: { paddingHorizontal: 4 },
  headText: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  colIdx: { width: 44, alignItems: 'center' },
  colNum: { flex: 1 },
  colEffort: { width: 56 },
  colTarget: { width: 64 },
  target: { color: colors.accent, fontSize: 13, textAlign: 'center' },
  colCheck: { width: 44, height: 40 },
  cell: { textAlign: 'center', paddingVertical: 8, paddingHorizontal: 4 },
  setRow: { borderRadius: 10, padding: 4 },
  setDone: { backgroundColor: 'rgba(76,195,138,0.12)' },
  idx: { color: colors.text, fontWeight: '600', fontSize: 16 },
  tag: { color: colors.warn, fontSize: 10, fontWeight: '700' },
  check: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  addSet: { alignItems: 'center', paddingVertical: 8 },
})
