import { useRouter } from 'expo-router'
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'
import { useStore } from '@/lib/store'
import { abandonDraft, doneCount, draftStore } from '@/lib/workout'
import { colors } from './ui'

export function confirmAbandon(onDone?: () => void) {
  Alert.alert('Abandon workout?', 'The workout in progress and all its sets will be lost.', [
    { text: 'Keep it', style: 'cancel' },
    {
      text: 'Abandon',
      style: 'destructive',
      onPress: () => {
        abandonDraft()
        onDone?.()
      },
    },
  ])
}

/** Shown above the tab bar while a workout is in progress. */
export function ActiveWorkoutBar() {
  const draft = useStore(draftStore)
  const router = useRouter()
  if (!draft) return null
  return (
    <View style={s.bar}>
      <Pressable style={s.main} onPress={() => router.push('/workout')} accessibilityRole="button" accessibilityLabel="Resume workout">
        <Text style={s.title} numberOfLines={1}>{draft.title || 'Workout'} in progress</Text>
        <Text style={s.sub}>{doneCount(draft)} set(s) done · tap to resume</Text>
      </Pressable>
      <Pressable onPress={() => confirmAbandon()} hitSlop={8} style={s.abandon} accessibilityRole="button">
        <Text style={{ color: colors.danger, fontWeight: '600' }}>Abandon</Text>
      </Pressable>
    </View>
  )
}

const s = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.panel2,
    borderTopWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 12,
  },
  main: { flex: 1 },
  title: { color: colors.text, fontWeight: '600' },
  sub: { color: colors.accent, fontSize: 12 },
  abandon: { paddingVertical: 6, paddingHorizontal: 8 },
})
