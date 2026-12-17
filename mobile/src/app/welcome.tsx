import { useRef, useState } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { Units } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { fromKg, parseNum, toKg } from '@/lib/format'
import { errorMessage, mutate } from '@/lib/local'
import { completeOnboarding, type OnboardingInput } from '@/lib/repo/onboarding'
import { importFromServer } from '@/lib/serverImport'
import { ImportCancelled } from '@/lib/serverFetch'
import { ServerConnect } from '@/components/ServerConnect'
import { Button, Card, Chip, Field, T, styles } from '@/components/ui'

type Step = 0 | 1 | 2
type Sex = 'm' | 'f' | 'other'

function optionalWeight(raw: string, label: string): { value: number | null; error?: string } {
  if (!raw.trim()) return { value: null }
  const v = parseNum(raw)
  if (v == null || !(v > 0)) return { value: null, error: `${label} must be a positive number.` }
  return { value: v }
}

function convertInput(raw: string, from: Units, to: Units): string {
  if (from === to || !raw.trim()) return raw
  const v = parseNum(raw)
  if (v == null) return raw
  return `${Number(fromKg(toKg(v, from), to).toFixed(2))}`
}

/** First launch: skippable personal info and training maxes, then optional server connection. */
export default function Welcome() {
  const { api, session } = useAuth()
  const [step, setStep] = useState<Step>(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()

  // Step 1: personal information.
  const [name, setName] = useState('')
  const [sex, setSex] = useState<Sex | null>(null)
  const [dotsFormula, setDotsFormula] = useState<'m' | 'f' | null>(null)
  const [units, setUnits] = useState<Units>('kg')
  const [unitsTouched, setUnitsTouched] = useState(false)
  const [bodyweight, setBodyweight] = useState('')

  // Step 2: training maxes.
  const [squat, setSquat] = useState('')
  const [bench, setBench] = useState('')
  const [deadlift, setDeadlift] = useState('')

  // Step 3: finish / optional server.
  const [showServer, setShowServer] = useState(false)
  const [serverBusy, setServerBusy] = useState(false)
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState(false)
  const [progress, setProgress] = useState<string>()
  const copyAttempt = useRef(0)

  const locked = busy || copying || serverBusy

  const switchUnits = (next: Units) => {
    if (next === units) return
    setBodyweight((v) => convertInput(v, units, next))
    setSquat((v) => convertInput(v, units, next))
    setBench((v) => convertInput(v, units, next))
    setDeadlift((v) => convertInput(v, units, next))
    setUnits(next)
    setUnitsTouched(true)
  }

  const chooseSex = (next: Sex) => {
    setSex(next)
    if (next === 'other') setDotsFormula(null)
    else setDotsFormula(next)
    setErr(undefined)
  }

  const skipPersonal = () => {
    setName('')
    setSex(null)
    setDotsFormula(null)
    setUnits('kg')
    setUnitsTouched(false)
    setBodyweight('')
    setErr(undefined)
    setStep(1)
  }

  const nextPersonal = () => {
    const bw = optionalWeight(bodyweight, 'Bodyweight')
    if (bw.error) return setErr(bw.error)
    if (sex === 'other' && !dotsFormula) return setErr('Choose a DOTS formula (male or female).')
    setErr(undefined)
    setStep(1)
  }

  const skipTrainingMaxes = () => {
    setSquat('')
    setBench('')
    setDeadlift('')
    setErr(undefined)
    setStep(2)
  }

  const nextTrainingMaxes = () => {
    for (const [raw, label] of [[squat, 'Squat'], [bench, 'Bench press'], [deadlift, 'Deadlift']] as const) {
      const v = optionalWeight(raw, `${label} training max`)
      if (v.error) return setErr(v.error)
    }
    setErr(undefined)
    setStep(2)
  }

  const finish = async () => {
    if (locked) return
    const bw = optionalWeight(bodyweight, 'Bodyweight')
    const tms = {
      squat: optionalWeight(squat, 'Squat training max'),
      bench: optionalWeight(bench, 'Bench press training max'),
      deadlift: optionalWeight(deadlift, 'Deadlift training max'),
    }
    const bad = bw.error ?? tms.squat.error ?? tms.bench.error ?? tms.deadlift.error
    if (bad) return setErr(bad)
    if (sex === 'other' && !dotsFormula) return setErr('Choose a DOTS formula (male or female).')
    setBusy(true)
    setErr(undefined)
    try {
      const input: OnboardingInput = {
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(sex ? { sex } : {}),
        ...(sex === 'other' && dotsFormula ? { dots_formula: dotsFormula } : {}),
        ...(unitsTouched ? { units } : {}),
        ...(bw.value != null ? { bodyweight: bw.value } : {}),
      }
      if (tms.squat.value != null || tms.bench.value != null || tms.deadlift.value != null) {
        input.trainingMaxes = { squat: tms.squat.value, bench: tms.bench.value, deadlift: tms.deadlift.value }
      }
      await mutate((db) => completeOnboarding(db, input))
      // The protected route guard swaps to (tabs) once the profile query refreshes.
    } catch (e) {
      setErr(errorMessage(e))
      setBusy(false)
    }
  }

  // Users of the previous version are already signed in: bring their data over.
  const copyFromServer = async () => {
    if (!api || locked) return
    const attempt = ++copyAttempt.current
    setCopying(true)
    setCopied(false)
    setErr(undefined)
    try {
      await importFromServer(api, (msg) => {
        if (attempt === copyAttempt.current) setProgress(msg)
      }, () => attempt === copyAttempt.current)
      if (attempt !== copyAttempt.current) return
      setCopied(true)
    } catch (e) {
      if (attempt !== copyAttempt.current || e instanceof ImportCancelled) return
      setErr(`${errorMessage(e)}\nYou can finish without it and copy later from Settings.`)
    } finally {
      if (attempt === copyAttempt.current) {
        setCopying(false)
        setProgress(undefined)
      }
    }
  }

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: 36 }]} keyboardShouldPersistTaps="handled">
          {step === 0 && (
            <>
              <T style={styles.h1}>Welcome to Weightroom</T>
              <T muted>Log workouts and follow programs. Everything is stored on this phone; a server is optional.</T>
              <T small muted>Step 1 of 3 · Personal information</T>

              <Field label="Name (optional)" value={name} onChangeText={setName} maxLength={60} />

              <View style={{ gap: 6 }}>
                <T small muted>Gender (optional)</T>
                <View style={styles.wrap}>
                  <Chip label="Male" active={sex === 'm'} onPress={() => chooseSex('m')} />
                  <Chip label="Female" active={sex === 'f'} onPress={() => chooseSex('f')} />
                  <Chip label="Other" active={sex === 'other'} onPress={() => chooseSex('other')} />
                </View>
              </View>
              {sex === 'other' && (
                <View style={{ gap: 6 }}>
                  <T small muted>DOTS formula</T>
                  <View style={styles.wrap}>
                    <Chip label="Male" active={dotsFormula === 'm'} onPress={() => setDotsFormula('m')} />
                    <Chip label="Female" active={dotsFormula === 'f'} onPress={() => setDotsFormula('f')} />
                  </View>
                </View>
              )}

              <View style={{ gap: 6 }}>
                <T small muted>Units</T>
                <View style={styles.wrap}>
                  <Chip label="kg" active={units === 'kg'} onPress={() => switchUnits('kg')} />
                  <Chip label="lb" active={units === 'lb'} onPress={() => switchUnits('lb')} />
                </View>
              </View>
              <Field
                label={`Bodyweight (optional, ${units})`}
                value={bodyweight}
                onChangeText={setBodyweight}
                keyboardType="decimal-pad"
              />

              {err && <T style={styles.error}>{err}</T>}
              <Button title="Next" onPress={nextPersonal} />
              <Button variant="ghost" title="Skip" onPress={skipPersonal} />
            </>
          )}

          {step === 1 && (
            <>
              <T style={styles.h1}>Training maxes</T>
              <T muted>A training max (TM) is about 90% of your 1-rep max. You can also set these later.</T>
              <T small muted>Step 2 of 3 · Squat, bench and deadlift ({units})</T>
              <Field label={`Squat (${units}, optional)`} value={squat} onChangeText={setSquat} keyboardType="decimal-pad" />
              <Field label={`Bench press (${units}, optional)`} value={bench} onChangeText={setBench} keyboardType="decimal-pad" />
              <Field label={`Deadlift (${units}, optional)`} value={deadlift} onChangeText={setDeadlift} keyboardType="decimal-pad" />
              {err && <T style={styles.error}>{err}</T>}
              <Button title="Next" onPress={nextTrainingMaxes} />
              <Button variant="ghost" title="Skip" onPress={skipTrainingMaxes} />
              <Button variant="ghost" title="Back" onPress={() => { setErr(undefined); setStep(0) }} />
            </>
          )}

          {step === 2 && (
            <>
              <T style={styles.h1}>You&apos;re all set</T>
              <T muted>You can change your profile, bodyweight and training maxes later in Settings.</T>
              <T small muted>Step 3 of 3 · Optional server</T>

              {session ? (
                <Card>
                  <T>Connected to {session.server}</T>
                  <T small muted>Copy your history, programs and training maxes to this phone. Values you entered are kept.</T>
                  <Button title="Copy my data" loading={copying} disabled={locked} onPress={() => void copyFromServer()} />
                  {copied && <T small style={{ color: '#4cc38a' }}>Copied. Tap Finish to continue.</T>}
                </Card>
              ) : showServer ? (
                <Card>
                  <T small muted>
                    Optional. The app keeps everything on this phone. A Weightroom server adds the web dashboard and Boostcamp history.
                  </T>
                  <ServerConnect
                    skipLabel="Skip server"
                    onSkip={() => setShowServer(false)}
                    onConnected={() => setShowServer(false)}
                    onBusyChange={setServerBusy}
                  />
                </Card>
              ) : (
                <Button variant="ghost" title="Connect a Weightroom server" onPress={() => setShowServer(true)} disabled={locked} />
              )}

              {progress && <T small muted>{progress}</T>}
              {err && <T style={styles.error}>{err}</T>}
              <Button title="Finish" loading={busy} disabled={locked} onPress={() => void finish()} />
              <Button variant="ghost" title="Back" onPress={() => { setErr(undefined); setStep(1) }} disabled={locked} />
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}
