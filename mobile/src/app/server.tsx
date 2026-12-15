import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Alert, KeyboardAvoidingView, Platform, ScrollView } from 'react-native'
import { ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { errorMessage } from '@/lib/local'
import { importFromServer } from '@/lib/serverImport'
import { Button, Field, T, styles } from '@/components/ui'

/** Connect to a Weightroom server (optional) and copy its data onto the phone. */
export default function Server() {
  const { signIn } = useAuth()
  const router = useRouter()
  const [server, setServer] = useState('')
  const [password, setPassword] = useState('')
  const [device, setDevice] = useState(`Phone (${Platform.OS})`)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string>()
  const [err, setErr] = useState<string>()

  const submit = async () => {
    setBusy(true)
    setErr(undefined)
    try {
      const api = await signIn(server, password, device.trim() || 'Phone')
      const r = await importFromServer(api, setProgress)
      Alert.alert(
        'Connected',
        `Copied to this phone: ${r.sessions} workout(s), ${r.programs} program(s), ${r.trainingMaxes} training max(es), ${r.bodyweight} bodyweight entr${r.bodyweight === 1 ? 'y' : 'ies'}.` +
          (r.unsupported.length ? `\nNot available on this server: ${r.unsupported.join(', ')}.` : ''),
      )
      router.back()
    } catch (e) {
      setErr(e instanceof ApiError && e.status === 0 ? `Cannot reach server. ${e.message}` : errorMessage(e))
    } finally {
      setBusy(false)
      setProgress(undefined)
    }
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <T muted>
          Optional. The app keeps everything on this phone. A Weightroom server adds the web dashboard and Boostcamp history:
          its data is copied to the phone, and new workouts are uploaded to it.
        </T>
        <Field
          label="Server"
          value={server}
          onChangeText={setServer}
          placeholder="https://weightroom.example.com"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          textContentType="URL"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          textContentType="password"
          placeholder="WEIGHTROOM_PASSWORD (leave empty if auth is off)"
          onSubmitEditing={submit}
        />
        <Field label="Device name" value={device} onChangeText={setDevice} maxLength={60} />
        {progress && <T small muted>{progress}</T>}
        {err && <T style={styles.error}>{err}</T>}
        <Button title="Connect" onPress={submit} loading={busy} disabled={!server.trim()} />
      </ScrollView>
    </KeyboardAvoidingView>
  )
}
