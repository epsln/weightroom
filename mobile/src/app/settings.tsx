import * as Application from 'expo-application'
import * as DocumentPicker from 'expo-document-picker'
import { File, Paths } from 'expo-file-system'
import { useRouter } from 'expo-router'
import * as Sharing from 'expo-sharing'
import { useState } from 'react'
import { Alert, ScrollView, View } from 'react-native'
import { useAuth } from '@/lib/auth'
import { collectBackup, parseBackup, replaceBackup } from '@/lib/backup'
import { errorMessage, mutate, query, useProfile, useQuery } from '@/lib/local'
import { queueStore, restoreQueue, suspendUploads, waitForUploads } from '@/lib/queue'
import { defaultLiftMap, updateProfile, type LiftMap } from '@/lib/repo/profile'
import { scalar } from '@/lib/repo/sql'
import { importFromServer } from '@/lib/serverImport'
import { useStore } from '@/lib/store'
import { draftStore } from '@/lib/workout'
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
      exercises: (await db.getAllAsync<{ name: string }>('SELECT name FROM exercises ORDER BY name COLLATE NOCASE', [])).map((e) => e.name),
    }),
    [],
  )
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string>()
  const [err, setErr] = useState<string>()

  const setUnits = (units: 'kg' | 'lb') => void mutate((db) => updateProfile(db, { units })).catch((e) => setErr(errorMessage(e)))
  const setDots = (dots_formula: 'm' | 'f') =>
    void mutate((db) => updateProfile(db, { dots_formula })).catch((e) => setErr(errorMessage(e)))
  const setLift = (name: string, lift: keyof LiftMap | null) => {
    const next: LiftMap = { squat: [], bench: [], deadlift: [] }
    for (const kind of ['squat', 'bench', 'deadlift'] as const) next[kind] = profile.lift_map[kind].filter((n) => n.toLowerCase() !== name.toLowerCase())
    if (lift) next[lift].push(name)
    void mutate((db) => updateProfile(db, { lift_map: next })).catch((e) => setErr(errorMessage(e)))
  }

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

  const exportAll = async () => {
    setBusy(true)
    setErr(undefined)
    try {
      await Promise.all([draftStore.ready, queueStore.ready])
      const backup = await query((db) => collectBackup(db, draftStore.get(), queueStore.get()))
      const file = new File(Paths.cache, `weightroom-backup-${backup.created_at.slice(0, 10)}.json`)
      await file.write(JSON.stringify(backup))
      await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: 'Save Weightroom backup' })
    } catch (e) { setErr(errorMessage(e)) }
    finally { setBusy(false) }
  }

  const importAll = async () => {
    setBusy(true)
    setErr(undefined)
    try {
      const pick = await DocumentPicker.getDocumentAsync({ type: 'application/json', copyToCacheDirectory: true })
      if (pick.canceled) return
      const file = new File(pick.assets[0].uri)
      const backup = parseBackup(JSON.parse(await file.text()))
      Alert.alert('Replace phone data?', `Backup from ${backup.created_at.slice(0, 10)}: ${backup.tables.sessions.length} workouts and ${backup.tables.programs.length} programs. All current phone data, including the active draft and pending uploads, will be replaced. Server sign-in is kept; restored uploads will be paused until you resume them.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Replace', style: 'destructive', onPress: () => {
          setBusy(true)
          suspendUploads()
          void waitForUploads().then(() => mutate(async (db) => {
            await replaceBackup(db, backup)
            // Stash non-SQLite state in the same commit for recovery if the app stops mid-restore.
            await db.runAsync('INSERT OR REPLACE INTO sync_state (key, value) VALUES (?, ?)', ['backup_restore_state', JSON.stringify({ draft: backup.draft, queue: backup.queue })])
          })).then(async () => {
            await draftStore.ready
            await queueStore.ready
            draftStore.set(backup.draft)
            await restoreQueue(backup.queue)
            await mutate((db) => db.runAsync('DELETE FROM sync_state WHERE key = ?', ['backup_restore_state']).then(() => undefined))
            Alert.alert('Restored', 'Your backup is now on this phone. Resume any pending uploads from Today after confirming their server.')
          }).catch((e) => setErr(errorMessage(e))).finally(() => setBusy(false))
        } },
      ])
    } catch (e) { setErr(errorMessage(e)) }
    finally { setBusy(false) }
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
        <Button variant="ghost" title="Export full backup" loading={busy} onPress={() => void exportAll()} />
        <Button variant="ghost" title="Restore backup (replace phone data)" loading={busy} onPress={() => void importAll()} />
      </Card>

      <Card>
        <T style={styles.h2}>Main lift mappings</T>
        <T small muted>Choose which local exercises count toward squat, bench and deadlift statistics.</T>
        {counts?.exercises.map((name) => {
          const assigned = (['squat', 'bench', 'deadlift'] as const).find((lift) => profile.lift_map[lift].some((n) => n.toLowerCase() === name.toLowerCase()))
          return <View key={name}>
            <T>{name}</T>
            <View style={styles.wrap}>
              {(['squat', 'bench', 'deadlift'] as const).map((lift) => <Chip key={lift} label={lift} active={assigned === lift} onPress={() => setLift(name, lift)} />)}
              <Chip label="None" active={!assigned} onPress={() => setLift(name, null)} />
            </View>
          </View>
        })}
        <Button variant="ghost" title="Restore default mappings" onPress={() => void mutate((db) => updateProfile(db, { lift_map: defaultLiftMap() })).catch((e) => setErr(errorMessage(e)))} />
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
      <Card>
        <T style={styles.h2}>About</T>
        <T small muted>
          {Application.nativeApplicationVersion ? `Version ${Application.nativeApplicationVersion}` : 'Development build'}
          {Application.nativeBuildVersion ? ` · Build ${Application.nativeBuildVersion}` : ''}
        </T>
      </Card>
    </ScrollView>
  )
}
