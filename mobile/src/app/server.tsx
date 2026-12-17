import { useRouter } from 'expo-router'
import { ScrollView } from 'react-native'
import { ServerConnect } from '@/components/ServerConnect'
import { T, styles } from '@/components/ui'

/** Connect to a Weightroom server (optional) and copy its data onto the phone. */
export default function Server() {
  const router = useRouter()
  const close = () => {
    if (router.canGoBack()) router.back()
    else router.replace('/')
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <T muted>
        Optional. The app keeps everything on this phone. A Weightroom server adds the web dashboard and Boostcamp history:
        its data is copied to the phone, and new workouts are uploaded to it.
      </T>
      <ServerConnect onSkip={close} />
    </ScrollView>
  )
}
