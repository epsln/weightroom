import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { AuthProvider, useAuth } from '@/lib/auth'
import { colors } from '@/components/ui'

export default function RootLayout() {
  return (
    <AuthProvider>
      <StatusBar style="light" />
      <RootStack />
    </AuthProvider>
  )
}

function RootStack() {
  const { session } = useAuth()
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.panel },
        headerTintColor: colors.text,
        contentStyle: { backgroundColor: colors.bg },
      }}
    >
      <Stack.Protected guard={session != null}>
        <Stack.Screen name="index" options={{ title: 'Weightroom' }} />
        <Stack.Screen name="workout" options={{ title: 'Workout', gestureEnabled: false }} />
        <Stack.Screen name="exercise-picker" options={{ title: 'Add exercise', presentation: 'modal' }} />
        <Stack.Screen name="session/[id]" options={{ title: 'Session' }} />
        <Stack.Screen name="programs/index" options={{ title: 'Programs' }} />
        <Stack.Screen name="programs/[id]" options={{ title: 'Program' }} />
        <Stack.Screen name="programs/edit" options={{ title: 'Program builder', gestureEnabled: false }} />
        <Stack.Screen name="programs/pick-exercise" options={{ title: 'Choose exercise', presentation: 'modal' }} />
        <Stack.Screen name="programs/presets" options={{ title: 'Presets', presentation: 'modal' }} />
        <Stack.Screen name="training-maxes" options={{ title: 'Training maxes' }} />
      </Stack.Protected>
      <Stack.Protected guard={session == null}>
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      </Stack.Protected>
    </Stack>
  )
}
