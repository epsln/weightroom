import { useState, type FormEvent } from 'react'
import { api } from '../api'

export function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErr(undefined)
    try {
      await api.login(password)
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="onboarding">
      <form className="card onboarding-card" onSubmit={submit}>
        <header>
          <h1>Weightroom</h1>
          <p className="muted">Enter the password set in <code>WEIGHTROOM_PASSWORD</code>.</p>
        </header>
        <div className="stack">
          <input type="password" autoComplete="current-password" value={password} autoFocus
            onChange={(e) => setPassword(e.target.value)} aria-label="Password" />
          {err && <p className="error">{err}</p>}
          <div>
            <button className="btn" type="submit" disabled={busy || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
          </div>
        </div>
      </form>
    </div>
  )
}
