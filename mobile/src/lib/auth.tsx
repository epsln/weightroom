import * as SecureStore from 'expo-secure-store'
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from 'react'
import { createApi, login, normalizeServer, type Api } from './api'

const KEY = 'weightroom.session'
let activeServer: string | null = null
export const isConnectedTo = (server: string) => activeServer === normalizeServer(server)

/** Optional connection to a Weightroom server. The app works without one. */
export interface ServerSession {
  server: string
  /** null when the server has auth disabled. */
  token: string | null
}

interface AuthValue {
  session: ServerSession | null
  /** null when no server is connected. */
  api: Api | null
  signIn: (server: string, password: string, deviceName: string) => Promise<Api>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)

function load(): ServerSession | null {
  try {
    const raw = SecureStore.getItem(KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as ServerSession
    activeServer = normalizeServer(s.server)
    return { server: activeServer, token: s.token }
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

  const signIn = useCallback(
    async (rawServer: string, password: string, deviceName: string) => {
      const server = normalizeServer(rawServer)
      const { token } = await login(server, password, deviceName)
      const api = createApi(server, token)
      await api.profile()
      update({ server, token })
      return api
    },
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
  const value = useMemo(() => ({ session, api, signIn, signOut }), [session, api, signIn, signOut])
  return <AuthContext value={value}>{children}</AuthContext>
}

export function useAuth(): AuthValue {
  const v = use(AuthContext)
  if (!v) throw new Error('useAuth outside AuthProvider')
  return v
}
