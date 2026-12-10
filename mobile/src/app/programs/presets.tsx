import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { PRESETS } from '@/lib/programs'
import { presetPick } from '@/lib/pickers'
import { Card, Chip, T, colors, styles } from '@/components/ui'

export default function Presets() {
  const router = useRouter()
  const [load, setLoad] = useState<'pct_1rm' | 'rpe'>('pct_1rm')
  const groups = [...new Set(PRESETS.map((p) => p.group))]

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <T small muted>Replaces this exercise&apos;s sets. You can edit every set afterwards.</T>
      <View style={styles.row}>
        <Text style={styles.label}>Load as</Text>
        <Chip label="% of TM" active={load === 'pct_1rm'} onPress={() => setLoad('pct_1rm')} />
        <Chip label="RPE" active={load === 'rpe'} onPress={() => setLoad('rpe')} />
      </View>
      {groups.map((g) => (
        <View key={g} style={{ gap: 8 }}>
          <Text style={styles.label}>{g}</Text>
          {PRESETS.filter((p) => p.group === g).map((p) => (
            <Pressable
              key={p.id}
              onPress={() => {
                presetPick.resolve({ presetId: p.id, load })
                router.back()
              }}
            >
              {({ pressed }) => (
                <Card style={pressed && { opacity: 0.7 }}>
                  <T style={{ fontWeight: '600' }}>{p.label}</T>
                  {p.amrapTm && load === 'pct_1rm' && <T small style={{ color: colors.accent }}>First AMRAP set updates the training max</T>}
                  <T small muted>
                    {p.sets
                      .map(([reps, pct, rpe, type]) => `${reps}${type === 'amrap' ? '+' : ''}${type === 'dropset' ? 'D' : ''}@${load === 'pct_1rm' ? `${pct}%` : rpe}`)
                      .join('  ')}
                  </T>
                </Card>
              )}
            </Pressable>
          ))}
        </View>
      ))}
    </ScrollView>
  )
}
