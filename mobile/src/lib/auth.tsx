import * as SecureStore from 'expo-secure-store'
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from 'react'
import { createApi, login, normalizeServer, type Api, type Units } from './api'

const KEY = 'weightroom.session'

interface Session {
  server: string
  /** null when the server has auth disabled. */
  token: string | null
  units: Units
}

interface AuthValue {
  session: Session | null
  api: Api | null
  signIn: (server: string, password: string, deviceName: string) => Promise<void>
  signOut: () => Promise<void>
  setUnits: (u: Units) => void
}

const AuthContext = createContext<AuthValue | null>(null)

function load(): Session | null {
  try {
    const raw = SecureStore.getItem(KEY)
    return raw ? (JSON.parse(raw) as Session) : null
  } catch {
    return null
  }
}

function persist(s: Session | null) {
  if (s) SecureStore.setItem(KEY, JSON.stringify(s))
  else void SecureStore.deleteItemAsync(KEY)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(load)

  const update = useCallback((s: Session | null) => {
    persist(s)
    setSession(s)
  }, [])

  const signIn = useCallback(
    async (rawServer: string, password: string, deviceName: string) => {
      const server = normalizeServer(rawServer)
      const { token } = await login(server, password, deviceName)
      const profile = await createApi(server, token).profile()
      update({ server, token, units: profile.units })
    },
    [update],
  )

  const signOut = useCallback(async () => {
    if (session?.token) {
      // Best effort: revoke server-side, but always forget locally.
      await createApi(session.server, session.token).logout().catch(() => {})
    }
    update(null)
  }, [session, update])

  const setUnits = useCallback((units: Units) => session && update({ ...session, units }), [session, update])

  const api = useMemo(() => (session ? createApi(session.server, session.token) : null), [session])
  const value = useMemo(() => ({ session, api, signIn, signOut, setUnits }), [session, api, signIn, signOut, setUnits])
  return <AuthContext value={value}>{children}</AuthContext>
}

export function useAuth(): AuthValue {
  const v = use(AuthContext)
  if (!v) throw new Error('useAuth outside AuthProvider')
  return v
}

/** For screens behind the auth guard. */
export function useApi(): Api {
  const { api } = useAuth()
  if (!api) throw new Error('Not signed in')
  return api
}
