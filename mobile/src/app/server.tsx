import { useRouter } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { Alert, KeyboardAvoidingView, Platform, ScrollView } from 'react-native'
import { ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { errorMessage } from '@/lib/local'
import { importFromServer } from '@/lib/serverImport'
import { CancelledConnection, connectAndImport } from '@/lib/serverConnection'
import { Button, Field, T, styles } from '@/components/ui'

/** Connect to a Weightroom server (optional) and copy its data onto the phone. */
export default function Server() {
  const { commitSession } = useAuth()
  const router = useRouter()
  const [server, setServer] = useState('')
  const [password, setPassword] = useState('')
  const [device, setDevice] = useState(`Phone (${Platform.OS})`)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string>()
  const [err, setErr] = useState<string>()
  const attempt = useRef(0)

  useEffect(() => () => {
    attempt.current++
  }, [])

  const submit = async () => {
    if (busy) return
    const current = ++attempt.current
    setBusy(true)
    setErr(undefined)
    try {
      const { pending, result } = await connectAndImport({
        rawServer: server,
        password,
        deviceName: device.trim() || 'Phone',
        progress: (msg) => {
          if (current === attempt.current) setProgress(msg)
        },
        isActive: () => current === attempt.current,
        importFromServer,
      })
      if (current !== attempt.current) return
      commitSession(pending.session)
      Alert.alert(
        'Connected',
        `Copied to this phone: ${result.sessions} workout(s), ${result.programs} program(s), ${result.trainingMaxes} training max(es), ${result.bodyweight} bodyweight entr${result.bodyweight === 1 ? 'y' : 'ies'}.` +
          (result.unsupported.length ? `\nNot available on this server: ${result.unsupported.join(', ')}.` : ''),
      )
      router.back()
    } catch (e) {
      if (current !== attempt.current || e instanceof CancelledConnection) return
      setErr(e instanceof ApiError && e.status === 0 ? `Cannot reach server. ${e.message}` : errorMessage(e))
    } finally {
      if (current === attempt.current) {
        setBusy(false)
        setProgress(undefined)
      }
    }
  }

  const skip = () => {
    attempt.current++
    setBusy(false)
    setProgress(undefined)
    router.back()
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
        <T small muted>
          HTTPS is required; plain HTTP addresses are rejected. For a self-hosted server, enable the HTTPS profile (Caddy) and
          install its root certificate on this phone.
        </T>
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
        <Button variant="ghost" title="Skip" onPress={skip} />
      </ScrollView>
    </KeyboardAvoidingView>
  )
}
