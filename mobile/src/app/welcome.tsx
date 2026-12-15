import { useRouter } from 'expo-router'
import { useState } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { Units } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { errorMessage, mutate } from '@/lib/local'
import { updateProfile } from '@/lib/repo/profile'
import { importFromServer } from '@/lib/serverImport'
import { Button, Card, Chip, Field, T, styles } from '@/components/ui'

/** First launch: a few local preferences. No server needed. */
export default function Welcome() {
  const { api, session } = useAuth()
  const router = useRouter()
  const [name, setName] = useState('')
  const [units, setUnits] = useState<Units>('kg')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string>()
  const [err, setErr] = useState<string>()

  const start = async () => {
    setBusy(true)
    setErr(undefined)
    try {
      await mutate((db) =>
        updateProfile(db, { name, units, plate_step_kg: units === 'lb' ? 2.26796 : 2.5, complete: true }),
      )
    } catch (e) {
      setErr(errorMessage(e))
      setBusy(false)
    }
  }

  // Users of the previous version are already signed in: bring their data over.
  const copyFromServer = async () => {
    if (!api) return
    setBusy(true)
    setErr(undefined)
    try {
      await importFromServer(api, setProgress)
      await mutate((db) => updateProfile(db, { complete: true }))
    } catch (e) {
      setErr(`${errorMessage(e)}\nYou can start without it and copy later from Settings.`)
      setBusy(false)
    } finally {
      setProgress(undefined)
    }
  }

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: 48 }]} keyboardShouldPersistTaps="handled">
          <T style={styles.h1}>Weightroom</T>
          <T muted>Log workouts and follow programs. Everything is stored on this phone; a server is optional.</T>

          {session && (
            <Card>
              <T>Connected to {session.server}</T>
              <T small muted>Copy your history, programs and training maxes to this phone.</T>
              <Button title="Copy my data" loading={busy} onPress={copyFromServer} />
            </Card>
          )}

          <Field label="Name (optional)" value={name} onChangeText={setName} maxLength={60} />
          <View style={{ gap: 6 }}>
            <T small muted>Units</T>
            <View style={styles.wrap}>
              <Chip label="kg" active={units === 'kg'} onPress={() => setUnits('kg')} />
              <Chip label="lb" active={units === 'lb'} onPress={() => setUnits('lb')} />
            </View>
          </View>
          {progress && <T small muted>{progress}</T>}
          {err && <T style={styles.error}>{err}</T>}
          <Button variant={session ? 'ghost' : 'primary'} title={session ? 'Start without copying' : 'Start'} loading={busy} onPress={start} />
          {!session && <Button variant="ghost" title="Connect a Weightroom server" onPress={() => router.push('/server')} />}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}
