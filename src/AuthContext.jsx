import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { api } from './api'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined)

  useEffect(() => {
    let alive = true
    api
      .me()
      .then((data) => alive && setUser(data.user || null))
      .catch(() => alive && setUser(null))
    return () => {
      alive = false
    }
  }, [])

  const login = useCallback(async (email, password) => {
    const data = await api.login({ email, password })
    if (data?.twoFactorRequired) return data
    setUser(data.user)
    return data.user
  }, [])

  const verifyTwoFactor = useCallback(async ({ challengeToken, code }) => {
    const data = await api.verifyTwoFactor({ challengeToken, code })
    setUser(data.user)
    return data
  }, [])

  const register = useCallback(async (payload) => {
    const data = await api.register(payload)
    if (data?.registrationVerificationRequired) return data
    setUser(data.user)
    return data.user
  }, [])

  const verifyRegistration = useCallback(async ({ pendingToken, code }) => {
    const data = await api.verifyRegistration({ pendingToken, code })
    setUser(data.user)
    return data
  }, [])

  const logout = useCallback(async () => {
    await api.logout().catch(() => {})
    setUser(null)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const data = await api.me()
      const nextUser = data.user || null
      setUser(nextUser)
      return nextUser
    } catch {
      setUser(null)
      return null
    }
  }, [])

  const updateProfile = useCallback(async (payload) => {
    const data = await api.updateProfile(payload)
    setUser(data.user)
    return data.user
  }, [])

  const value = useMemo(
    () => ({ user, loading: user === undefined, login, verifyTwoFactor, register, verifyRegistration, logout, refresh, updateProfile }),
    [user, login, verifyTwoFactor, register, verifyRegistration, logout, refresh, updateProfile],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth должен использоваться внутри AuthProvider')
  return ctx
}
