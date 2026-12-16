import { createApi, isHttpsServer, login, normalizeServer, validateServer, type Api } from './api'

/** Optional connection to a Weightroom server. The app works without one. */
export interface ServerSession {
  server: string
  /** null when the server has auth disabled. */
  token: string | null
}

export interface PendingConnection {
  session: ServerSession
  api: Api
}

export interface ImportSummary {
  sessions: number
  programs: number
  trainingMaxes: number
  bodyweight: number
  /** Categories the connected server does not provide (an older Weightroom server). */
  unsupported: string[]
}

export class CancelledConnection extends Error {
  constructor() {
    super('Connection cancelled')
    this.name = 'CancelledConnection'
  }
}

/** Read a persisted session, rejecting legacy plain-HTTP addresses. */
export function parseStoredSession(raw: string | null): ServerSession | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<ServerSession> | null
    if (!parsed || typeof parsed.server !== 'string') return null
    if (typeof parsed.token !== 'string' && parsed.token !== null) return null
    const server = normalizeServer(parsed.server)
    if (!isHttpsServer(server)) return null
    return { server, token: parsed.token }
  } catch {
    return null
  }
}

/** Log in and verify the server without persisting the session yet. */
export async function authenticateServer(rawServer: string, password: string, deviceName: string): Promise<PendingConnection> {
  const server = validateServer(rawServer)
  const { token } = await login(server, password, deviceName)
  const api = createApi(server, token)
  try {
    await api.profile()
  } catch (e) {
    if (token) await api.logout().catch(() => {})
    throw e
  }
  return { session: { server, token }, api }
}

/** Best-effort server-side sign-out for a connection that was never committed locally. */
export async function discardConnection(pending: PendingConnection): Promise<void> {
  if (!pending.session.token) return
  await pending.api.logout().catch(() => {})
}

export interface ConnectOptions {
  rawServer: string
  password: string
  deviceName: string
  progress?: (msg: string) => void
  isActive?: () => boolean
  authenticate?: (rawServer: string, password: string, deviceName: string) => Promise<PendingConnection>
  importFromServer: (
    api: Api,
    progress?: (msg: string) => void,
    isActive?: () => boolean,
  ) => Promise<ImportSummary>
  discard?: (pending: PendingConnection) => Promise<void>
}

/**
 * Connect and import as one attempt. The session is only returned after the import
 * succeeds; failed or skipped attempts are discarded without persisting anything.
 */
export async function connectAndImport(
  options: ConnectOptions,
): Promise<{ pending: PendingConnection; result: ImportSummary }> {
  const active = options.isActive ?? (() => true)
  if (!active()) throw new CancelledConnection()
  let pending: PendingConnection | null = null
  try {
    pending = await (options.authenticate ?? authenticateServer)(options.rawServer, options.password, options.deviceName)
    if (!active()) throw new CancelledConnection()
    const result = await options.importFromServer(pending.api, options.progress, active)
    if (!active()) throw new CancelledConnection()
    return { pending, result }
  } catch (e) {
    if (pending) await (options.discard ?? discardConnection)(pending).catch(() => {})
    if (e instanceof CancelledConnection) throw e
    if (!active()) throw new CancelledConnection()
    throw e
  }
}
