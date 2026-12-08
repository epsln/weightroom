import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { View } from 'react-native'
import { AuthProvider } from '@/lib/auth'
import { useProfile } from '@/lib/local'
import { importLegacyQueue } from '@/lib/migrateLegacy'
import { Button, T, colors, styles } from '@/components/ui'

export default function RootLayout() {
  return (
    <AuthProvider>
      <StatusBar style="light" />
      <RootStack />
    </AuthProvider>
  )
}

function RootStack() {
  const profile = useProfile()
  useEffect(() => {
    void importLegacyQueue().catch(() => {})
  }, [])
  // Everything lives on the phone: wait for the local database, not for a server.
  if (profile.error) {
    return (
      <View style={[styles.screen, styles.content, { justifyContent: 'center' }]}>
        <T style={styles.h2}>Could not open your data</T>
        <T style={styles.error}>{profile.error}</T>
        <Button title="Retry" onPress={profile.retry} />
      </View>
    )
  }
  if (!profile.loaded) {
    return (
      <View style={[styles.screen, styles.content, { justifyContent: 'center' }]}>
        <T muted>Opening…</T>
      </View>
    )
  }
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.panel },
        headerTintColor: colors.text,
        contentStyle: { backgroundColor: colors.bg },
      }}
    >
      <Stack.Protected guard={profile.onboarded}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'Weightroom' }} />
        <Stack.Screen name="workout" options={{ title: 'Workout', gestureEnabled: false }} />
        <Stack.Screen name="exercise-picker" options={{ title: 'Add exercise', presentation: 'modal' }} />
        <Stack.Screen name="session/[id]" options={{ title: 'Session' }} />
        <Stack.Screen name="edit-session" options={{ title: 'Edit workout' }} />
        <Stack.Screen name="choose-day" options={{ title: 'Choose a day', presentation: 'modal' }} />
        <Stack.Screen name="programs/[id]" options={{ title: 'Program' }} />
        <Stack.Screen name="programs/edit" options={{ title: 'Program builder', gestureEnabled: false }} />
        <Stack.Screen name="programs/pick-exercise" options={{ title: 'Choose exercise', presentation: 'modal' }} />
        <Stack.Screen name="programs/presets" options={{ title: 'Presets', presentation: 'modal' }} />
        <Stack.Screen name="training-maxes" options={{ title: 'Training maxes' }} />
        <Stack.Screen name="settings" options={{ title: 'Settings' }} />
      </Stack.Protected>
      <Stack.Protected guard={!profile.onboarded}>
        <Stack.Screen name="welcome" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Screen name="server" options={{ title: 'Server', presentation: 'modal' }} />
    </Stack>
  )
}
