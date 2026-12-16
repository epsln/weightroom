import * as SecureStore from 'expo-secure-store'
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from 'react'
import { createApi, normalizeServer, validateServer, type Api } from './api'
import { parseStoredSession, type ServerSession } from './serverConnection'

export type { ServerSession } from './serverConnection'

const KEY = 'weightroom.session'
let activeServer: string | null = null
export const isConnectedTo = (server: string) => activeServer === normalizeServer(server)

interface AuthValue {
  session: ServerSession | null
  /** null when no server is connected. */
  api: Api | null
  /** Persist a session after its server import succeeded. */
  commitSession: (session: ServerSession) => void
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)

function load(): ServerSession | null {
  try {
    const raw = SecureStore.getItem(KEY)
    if (!raw) return null
    const s = parseStoredSession(raw)
    if (!s) {
      // Older app versions could store plain HTTP servers: require reconnecting over HTTPS.
      void SecureStore.deleteItemAsync(KEY)
      return null
    }
    activeServer = s.server
    return s
  } catch {
    return null
  }
}

function persist(s: ServerSession | null) {
  if (s) SecureStore.setItem(KEY, JSON.stringify(s))
  else void SecureStore.deleteItemAsync(KEY)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<ServerSession | null>(load)

  const update = useCallback((s: ServerSession | null) => {
    persist(s)
    activeServer = s?.server ?? null
    setSession(s)
  }, [])

  const commitSession = useCallback(
    (s: ServerSession) => update({ server: validateServer(s.server), token: s.token }),
    [update],
  )

  /** Forget the server. Local data stays. */
  const signOut = useCallback(async () => {
    if (session?.token) {
      await createApi(session.server, session.token).logout().catch(() => {})
    }
    update(null)
  }, [session, update])

  const api = useMemo(() => (session ? createApi(session.server, session.token) : null), [session])
  const value = useMemo(() => ({ session, api, commitSession, signOut }), [session, api, commitSession, signOut])
  return <AuthContext value={value}>{children}</AuthContext>
}

export function useAuth(): AuthValue {
  const v = use(AuthContext)
  if (!v) throw new Error('useAuth outside AuthProvider')
  return v
}
