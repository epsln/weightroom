import { useRouter } from 'expo-router'
import { useState } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { errorMessage, mutate, useQuery } from '@/lib/local'
import { importProgram, listPrograms } from '@/lib/repo/programs'
import { Button, Card, Field, T, colors, styles } from '@/components/ui'

export default function Programs() {
  const router = useRouter()
  const { data, error, loading } = useQuery(listPrograms, [])
  const items = data ?? []
  const [err, setErr] = useState<string>()
  const [importing, setImporting] = useState(false)
  const [json, setJson] = useState('')

  const doImport = async () => {
    setErr(undefined)
    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch {
      setErr('That is not valid JSON.')
      return
    }
    try {
      const id = await mutate((db) => importProgram(db, parsed))
      setJson('')
      setImporting(false)
      router.push({ pathname: '/programs/[id]', params: { id } })
    } catch (e) {
      setErr(errorMessage(e))
    }
  }

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={items}
      keyExtractor={(p) => String(p.id)}
      ListHeaderComponent={
        <View style={{ gap: 10 }}>
          <View style={styles.row}>
            <Button title="New program" style={{ flex: 1 }} onPress={() => router.push('/programs/edit')} />
            <Button variant="ghost" title={importing ? 'Cancel' : 'Import'} onPress={() => setImporting((v) => !v)} />
          </View>
          <Button variant="ghost" title="Training maxes & plate step" onPress={() => router.push('/training-maxes')} />
          {importing && (
            <Card>
              <Field
                label="Paste exported program JSON"
                value={json}
                onChangeText={setJson}
                multiline
                autoCapitalize="none"
                autoCorrect={false}
                style={[styles.input, { minHeight: 120, textAlignVertical: 'top' }]}
              />
              <Button title="Import" disabled={!json.trim()} onPress={doImport} />
            </Card>
          )}
          {(err ?? error) && <T style={styles.error}>{err ?? error}</T>}
        </View>
      }
      renderItem={({ item }) => (
        <Pressable onPress={() => router.push({ pathname: '/programs/[id]', params: { id: String(item.id) } })}>
          <Card style={{ marginTop: 10 }}>
            <View style={[styles.row, { justifyContent: 'space-between' }]}>
              <T style={{ fontWeight: '600', flex: 1 }}>{item.name}</T>
              {item.enrollment && <T small style={{ color: colors.ok }}>Active</T>}
            </View>
            <T small muted>
              {item.weeks_count} week(s) · {item.days_per_week} day(s)/week
              {item.enrollment ? ` · at week ${item.enrollment.current_week}, day ${item.enrollment.current_day}` : ''}
            </T>
          </Card>
        </Pressable>
      )}
      ListEmptyComponent={loading ? undefined : <T muted style={{ marginTop: 10 }}>No programs yet.</T>}
    />
  )
}
