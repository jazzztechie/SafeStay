import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { supabase } from './supabase'

type AuthValue = { user: User | null; session: Session | null; loading: boolean; error: string; signOut: () => Promise<void> }
const AuthContext = createContext<AuthValue>({ user: null, session: null, loading: false, error: '', signOut: async () => {} })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(Boolean(supabase))
  const [error, setError] = useState('')
  useEffect(() => {
    if (!supabase) return
    let active = true
    supabase.auth.getSession().then(({ data, error: authError }) => {
      if (!active) return
      setSession(data.session)
      if (authError) setError(authError.message)
      setLoading(false)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next)
      setLoading(false)
    })
    return () => { active = false; subscription.unsubscribe() }
  }, [])
  async function signOut() { if (supabase) { const { error: e } = await supabase.auth.signOut(); if (e) setError(e.message) } }
  return <AuthContext.Provider value={{ user: session?.user ?? null, session, loading, error, signOut }}>{children}</AuthContext.Provider>
}
export const useAuth = () => useContext(AuthContext)
