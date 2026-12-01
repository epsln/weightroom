import { Tabs } from 'expo-router'
import { BottomTabBar } from 'expo-router/tabs'
import { View } from 'react-native'
import { ActiveWorkoutBar } from '@/components/ActiveWorkoutBar'
import { HistoryIcon, ProgramsIcon, StatsIcon, TodayIcon } from '@/components/icons'
import { colors } from '@/components/ui'

export default function TabLayout() {
  return (
    <Tabs
      tabBar={(props) => (
        <View>
          <ActiveWorkoutBar />
          <BottomTabBar {...props} />
        </View>
      )}
      screenOptions={{
        headerStyle: { backgroundColor: colors.panel },
        headerTintColor: colors.text,
        sceneStyle: { backgroundColor: colors.bg },
        tabBarStyle: { backgroundColor: colors.panel, borderTopColor: colors.border },
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Today', tabBarIcon: ({ color }) => <TodayIcon color={color} /> }} />
      <Tabs.Screen name="history" options={{ title: 'History', tabBarIcon: ({ color }) => <HistoryIcon color={color} /> }} />
      <Tabs.Screen name="stats" options={{ title: 'Statistics', tabBarIcon: ({ color }) => <StatsIcon color={color} /> }} />
      <Tabs.Screen name="programs" options={{ title: 'Programs', tabBarIcon: ({ color }) => <ProgramsIcon color={color} /> }} />
    </Tabs>
  )
}
