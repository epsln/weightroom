import { useEffect, useRef, useState } from 'react'
import { Alert, Platform, View } from 'react-native'
import { ApiError, PLAINTEXT_HTTP_WARNING, isInsecureServer } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { errorMessage } from '@/lib/local'
import { importFromServer } from '@/lib/serverImport'
import { CancelledConnection, connectAndImport, type ImportSummary } from '@/lib/serverConnection'
import { Button, Field, T, colors, styles } from './ui'

export function ServerConnect({
  onConnected,
  onSkip,
  skipLabel = 'Skip',
  onBusyChange,
}: {
  onConnected?: (result: ImportSummary) => void
  onSkip: () => void
  skipLabel?: string
  onBusyChange?: (busy: boolean) => void
}) {
  const { commitSession } = useAuth()
  const [server, setServer] = useState('')
  const [password, setPassword] = useState('')
  const [device, setDevice] = useState(`Phone (${Platform.OS})`)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string>()
  const [err, setErr] = useState<string>()
  const attempt = useRef(0)

  const setWorking = (working: boolean) => {
    setBusy(working)
    onBusyChange?.(working)
  }

  useEffect(() => () => {
    attempt.current++
  }, [])

  const submit = async () => {
    if (busy) return
    const current = ++attempt.current
    setWorking(true)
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
      setWorking(false)
      setProgress(undefined)
      Alert.alert(
        'Connected',
        `Copied to this phone: ${result.sessions} workout(s), ${result.programs} program(s), ${result.trainingMaxes} training max(es), ${result.bodyweight} bodyweight entr${result.bodyweight === 1 ? 'y' : 'ies'}.` +
          (result.unsupported.length ? `\nNot available on this server: ${result.unsupported.join(', ')}.` : ''),
      )
      onConnected?.(result)
    } catch (e) {
      if (current !== attempt.current || e instanceof CancelledConnection) return
      setErr(e instanceof ApiError && e.status === 0 ? `Cannot reach server. ${e.message}` : errorMessage(e))
    } finally {
      if (current === attempt.current) {
        setWorking(false)
        setProgress(undefined)
      }
    }
  }

  const skip = () => {
    if (busy) return
    attempt.current++
    setErr(undefined)
    setProgress(undefined)
    onSkip()
  }

  const insecure = isInsecureServer(server)

  return (
    <View style={{ gap: 12 }}>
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
          Addresses without a scheme use HTTPS. For a self-hosted server on a trusted network you can enter an explicit http://
          address; for remote access use the HTTPS profile (Caddy) and install its root certificate on this phone.
        </T>
        {insecure && <T small style={{ color: colors.warn }}>{PLAINTEXT_HTTP_WARNING}</T>}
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
        <Button title="Connect" onPress={submit} loading={busy} disabled={busy || !server.trim()} />
        <Button variant="ghost" title={skipLabel} onPress={skip} disabled={busy} />
    </View>
  )
}
