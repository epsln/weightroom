import { useState } from 'react'
import { KeyboardAvoidingView, Modal, Platform, ScrollView, View } from 'react-native'
import type { Units } from '@/lib/types'
import type { TrainingMaxRequirement } from '@/lib/repo/programs'
import { fmtWeight, fromKg, parseNum, toKg } from '@/lib/format'
import { Button, Field, T, styles } from './ui'

export function TrainingMaxPrompt({
  programName,
  requirements,
  units,
  busy,
  error,
  onConfirm,
  onSkip,
  onCancel,
}: {
  programName: string
  requirements: TrainingMaxRequirement[]
  units: Units
  busy?: boolean
  error?: string
  onConfirm: (updatesKg: Record<string, number>) => void
  onSkip: () => void
  onCancel: () => void
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      requirements.map((r) => [r.exercise_id, r.weight_kg != null ? String(Number(fromKg(r.weight_kg, units).toFixed(2))) : '']),
    ),
  )
  const [localErr, setLocalErr] = useState<string>()

  const canSkip = requirements.every((r) => r.weight_kg != null)

  const confirm = () => {
    const updates: Record<string, number> = {}
    for (const r of requirements) {
      const raw = values[r.exercise_id] ?? ''
      if (!raw.trim()) {
        if (r.weight_kg == null) return setLocalErr(`Enter a training max for ${r.exercise}.`)
        continue
      }
      const v = parseNum(raw)
      if (v == null || !(v > 0)) return setLocalErr(`${r.exercise} training max must be a positive number.`)
      const kg = Math.round(toKg(v, units) * 100) / 100
      if (kg > 1000) return setLocalErr(`${r.exercise} training max is too heavy.`)
      if (r.weight_kg == null || Math.abs(kg - r.weight_kg) > 0.005) updates[r.exercise_id] = kg
    }
    setLocalErr(undefined)
    onConfirm(updates)
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onCancel}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <View style={[styles.sheet, { maxHeight: '88%' }]}>
          <T style={styles.h2}>Training maxes for {programName}</T>
          <T small muted>
            Review your previous cycle&apos;s training maxes. Leave a field unchanged to keep it, or enter a new value for this cycle.
          </T>
          <ScrollView contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">
            {requirements.map((r) => (
              <View key={r.exercise_id} style={{ gap: 4 }}>
                <Field
                  label={`${r.exercise} (${units})`}
                  value={values[r.exercise_id] ?? ''}
                  onChangeText={(v) => setValues((old) => ({ ...old, [r.exercise_id]: v }))}
                  keyboardType="decimal-pad"
                />
                <T small muted>
                  {r.weight_kg != null ? `Previous: ${fmtWeight(r.weight_kg, units)} ${units}` : 'No training max set yet'}
                </T>
              </View>
            ))}
          </ScrollView>
          {!canSkip && <T small muted>Enter values for lifts without a training max to start this program.</T>}
          {(localErr ?? error) && <T style={styles.error}>{localErr ?? error}</T>}
          <Button title="Save and start" loading={busy} disabled={busy} onPress={confirm} />
          <Button variant="ghost" title="Skip" disabled={busy || !canSkip} onPress={onSkip} />
          <Button variant="ghost" title="Cancel" disabled={busy} onPress={onCancel} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
