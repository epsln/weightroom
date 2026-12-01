import { useState } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Button, Field, T, styles } from '@/components/ui'

export default function SignIn() {
  const { signIn } = useAuth()
  const [server, setServer] = useState('')
  const [password, setPassword] = useState('')
  const [device, setDevice] = useState(`Phone (${Platform.OS})`)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()

  const submit = async () => {
    setBusy(true)
    setErr(undefined)
    try {
      await signIn(server, password, device.trim() || 'Phone')
    } catch (e) {
      const msg = e instanceof ApiError ? (e.status === 0 ? `Cannot reach server. ${e.message}` : e.message) : String(e)
      setErr(msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: 48 }]} keyboardShouldPersistTaps="handled">
          <T style={styles.h1}>Weightroom</T>
          <T muted>Connect to your Weightroom server. Use its HTTPS address.</T>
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
          {err && <T style={styles.error}>{err}</T>}
          <Button title="Sign in" onPress={submit} loading={busy} disabled={!server.trim()} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}
