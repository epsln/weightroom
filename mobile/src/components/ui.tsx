import type { ReactNode } from 'react'
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native'

export const colors = {
  bg: '#0f1115',
  panel: '#181b22',
  panel2: '#20242d',
  border: '#2c313c',
  text: '#e6e8ee',
  muted: '#8b93a3',
  accent: '#6ea8fe',
  ok: '#4cc38a',
  danger: '#f06a6a',
  warn: '#f0b45a',
}

export function Button({
  title,
  variant = 'primary',
  loading,
  style,
  disabled,
  ...rest
}: PressableProps & { title: string; variant?: 'primary' | 'ghost' | 'danger'; loading?: boolean; style?: StyleProp<ViewStyle> }) {
  const off = disabled || loading
  return (
    <Pressable
      accessibilityRole="button"
      disabled={off}
      style={({ pressed }) => [
        styles.btn,
        variant === 'ghost' && styles.btnGhost,
        variant === 'danger' && styles.btnDanger,
        pressed && { opacity: 0.7 },
        off && { opacity: 0.5 },
        style,
      ]}
      {...rest}
    >
      {loading ? (
        <ActivityIndicator color={colors.text} />
      ) : (
        <Text style={[styles.btnText, variant === 'ghost' && { color: colors.accent }]}>{title}</Text>
      )}
    </Pressable>
  )
}

export function Field({ label, ...props }: TextInputProps & { label?: string }) {
  return (
    <View style={{ gap: 6 }}>
      {label && <Text style={styles.label}>{label}</Text>}
      <TextInput placeholderTextColor={colors.muted} style={styles.input} {...props} />
    </View>
  )
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>
}

export function T({ children, style, muted, small }: { children: ReactNode; style?: StyleProp<TextStyle>; muted?: boolean; small?: boolean }) {
  return <Text style={[styles.text, muted && { color: colors.muted }, small && { fontSize: 13 }, style]}>{children}</Text>
}

export function Chip({ label, active, onPress }: { label: string; active?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, active && styles.chipActive, pressed && { opacity: 0.7 }]}
    >
      <Text style={{ color: active ? '#0b0d12' : colors.text, fontSize: 13, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  )
}

export const styles = StyleSheet.create({
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6 },
  chipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, gap: 14 },
  text: { color: colors.text, fontSize: 15 },
  h1: { color: colors.text, fontSize: 24, fontWeight: '700' },
  h2: { color: colors.text, fontSize: 18, fontWeight: '600' },
  label: { color: colors.muted, fontSize: 13, fontWeight: '500' },
  input: {
    backgroundColor: colors.panel2,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    color: colors.text,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  card: { backgroundColor: colors.panel, borderColor: colors.border, borderWidth: 1, borderRadius: 14, padding: 14, gap: 10 },
  btn: { backgroundColor: colors.accent, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center' },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.border },
  btnDanger: { backgroundColor: colors.danger },
  btnText: { color: '#0b0d12', fontWeight: '600', fontSize: 16 },
  error: { color: colors.danger },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
})
