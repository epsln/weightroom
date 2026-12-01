import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { fmtDuration } from '@/lib/format'
import { adjustRest, stopRest, useRestTimer } from '@/lib/timer'
import { colors } from './ui'

export function RestBar() {
  const { remaining, total } = useRestTimer()
  const insets = useSafeAreaInsets()
  if (remaining == null) return null
  const pct = total > 0 ? Math.min(1, remaining / total) : 0
  return (
    <View style={[s.bar, { paddingBottom: 10 + insets.bottom }]}>
      <View style={[s.progress, { width: `${pct * 100}%` }]} />
      <Btn label="−15" onPress={() => void adjustRest(-15)} />
      <Text style={s.time} accessibilityLiveRegion="polite">Rest {fmtDuration(remaining)}</Text>
      <Btn label="+15" onPress={() => void adjustRest(15)} />
      <Btn label="Skip" onPress={() => void stopRest()} />
    </View>
  )
}

function Btn({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [s.btn, pressed && { opacity: 0.6 }]} hitSlop={6}>
      <Text style={s.btnText}>{label}</Text>
    </Pressable>
  )
}

const s = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 10,
    backgroundColor: colors.panel2,
    borderTopWidth: 1,
    borderColor: colors.border,
  },
  progress: { position: 'absolute', top: 0, left: 0, height: 3, backgroundColor: colors.accent },
  time: { flex: 1, color: colors.text, fontSize: 20, fontWeight: '700', textAlign: 'center', fontVariant: ['tabular-nums'] },
  btn: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: colors.border },
  btnText: { color: colors.accent, fontWeight: '600' },
})
