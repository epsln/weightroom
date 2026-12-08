import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Alert, ScrollView, View } from 'react-native'
import { useAuth } from '@/lib/auth'
import { errorMessage, mutate, useProfile, useQuery } from '@/lib/local'
import { queueStore } from '@/lib/queue'
import { updateProfile } from '@/lib/repo/profile'
import { scalar } from '@/lib/repo/sql'
import { importFromServer } from '@/lib/serverImport'
import { useStore } from '@/lib/store'
import { Button, Card, Chip, T, styles } from '@/components/ui'

export default function Settings() {
  const profile = useProfile()
  const { api, session, signOut } = useAuth()
  const router = useRouter()
  const queue = useStore(queueStore)
  const { data: counts } = useQuery(
    async (db) => ({
      sessions: (await scalar<number>(db, 'SELECT COUNT(*) FROM sessions')) ?? 0,
      programs: (await scalar<number>(db, 'SELECT COUNT(*) FROM programs')) ?? 0,
    }),
    [],
  )
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string>()
  const [err, setErr] = useState<string>()

  const setUnits = (units: 'kg' | 'lb') => void mutate((db) => updateProfile(db, { units })).catch((e) => setErr(errorMessage(e)))
  const setDots = (dots_formula: 'm' | 'f') =>
    void mutate((db) => updateProfile(db, { dots_formula })).catch((e) => setErr(errorMessage(e)))

  const copy = async () => {
    if (!api) return
    setBusy(true)
    setErr(undefined)
    try {
      const r = await importFromServer(api, setProgress)
      Alert.alert(
        'Done',
        `New on this phone: ${r.sessions} workout(s), ${r.programs} program(s), ${r.trainingMaxes} training max(es).` +
          (r.unsupported.length ? `\nNot available on this server: ${r.unsupported.join(', ')}.` : ''),
      )
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(false)
      setProgress(undefined)
    }
  }

  const disconnect = () =>
    Alert.alert(
      'Disconnect from the server?',
      `Everything stays on this phone.${queue.length ? ` ${queue.length} workout(s) not uploaded yet will not be sent.` : ''}`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Disconnect', style: 'destructive', onPress: () => void signOut() },
      ],
    )

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Card>
        <T style={styles.h2}>Preferences</T>
        <T small muted>Units</T>
        <View style={styles.wrap}>
          <Chip label="kg" active={profile.units === 'kg'} onPress={() => setUnits('kg')} />
          <Chip label="lb" active={profile.units === 'lb'} onPress={() => setUnits('lb')} />
        </View>
        <T small muted>DOTS formula</T>
        <View style={styles.wrap}>
          <Chip label="Men" active={profile.dots_formula === 'm'} onPress={() => setDots('m')} />
          <Chip label="Women" active={profile.dots_formula === 'f'} onPress={() => setDots('f')} />
        </View>
        <Button variant="ghost" title="Training maxes & plate step" onPress={() => router.push('/training-maxes')} />
      </Card>

      <Card>
        <T style={styles.h2}>On this phone</T>
        <T small muted>
          {counts ? `${counts.sessions} workout(s) · ${counts.programs} program(s)` : '…'}
        </T>
      </Card>

      <Card>
        <T style={styles.h2}>Server</T>
        {session ? (
          <>
            <T>{session.server}</T>
            <T small muted>
              New workouts are uploaded to it{queue.length ? ` (${queue.length} waiting)` : ''}. Programs and other changes made on
              the phone stay on the phone for now.
            </T>
            <Button variant="ghost" title="Copy new data from the server" loading={busy} onPress={copy} />
            <Button variant="ghost" title="Disconnect" onPress={disconnect} />
          </>
        ) : (
          <>
            <T small muted>Not connected. The app works fully without a server.</T>
            <Button variant="ghost" title="Connect a Weightroom server" onPress={() => router.push('/server')} />
          </>
        )}
        {progress && <T small muted>{progress}</T>}
        {err && <T style={styles.error}>{err}</T>}
      </Card>
    </ScrollView>
  )
}
