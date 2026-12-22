import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import { resetViewerSessionState } from './store'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined)
  const versionRef = useRef(0)
  const userRef = useRef(undefined)

  const applyUser = useCallback((nextUser) => {
    userRef.current = nextUser
    setUser(nextUser)
  }, [])

  const commitUser = useCallback((nextUser) => {
    const previous = userRef.current
    const resolved = nextUser ?? null
    if (!resolved || (previous && resolved && previous.id !== resolved.id)) {
      resetViewerSessionState()
    }
    versionRef.current += 1
    applyUser(resolved)
  }, [applyUser])

  useEffect(() => {
    let alive = true
    const version = ++versionRef.current
    api
      .me()
      .then((data) => {
        if (!alive || version !== versionRef.current) return
        const nextUser = data?.user || null
        userRef.current = nextUser
        setUser(nextUser)
      })
      .catch(() => {
        if (!alive || version !== versionRef.current) return
        userRef.current = null
        setUser(null)
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const handleUnauthorized = () => {
      resetViewerSessionState()
      // Отменяем результаты уже летящих me()/refresh(), чтобы они не вернули пользователя после 401.
      versionRef.current += 1
      userRef.current = null
      setUser(null)
    }
    window.addEventListener('jc:unauthorized', handleUnauthorized)
    return () => window.removeEventListener('jc:unauthorized', handleUnauthorized)
  }, [])

  const login = useCallback(async (email, password) => {
    const data = await api.login({ email, password })
    if (data?.twoFactorRequired) return data
    commitUser(data?.user ?? null)
    return data?.user
  }, [commitUser])

  const verifyTwoFactor = useCallback(async ({ challengeToken, code }) => {
    const data = await api.verifyTwoFactor({ challengeToken, code })
    commitUser(data?.user ?? null)
    return data
  }, [commitUser])

  const register = useCallback(async (payload) => {
    const data = await api.register(payload)
    if (data?.registrationVerificationRequired) return data
    commitUser(data?.user ?? null)
    return data?.user
  }, [commitUser])

  const verifyRegistration = useCallback(async ({ pendingToken, code }) => {
    const data = await api.verifyRegistration({ pendingToken, code })
    commitUser(data?.user ?? null)
    return data
  }, [commitUser])

  const logout = useCallback(async () => {
    versionRef.current += 1
    await api.logout().catch(() => {})
    commitUser(null)
  }, [commitUser])

  const refresh = useCallback(async () => {
    const version = ++versionRef.current
    try {
      const data = await api.me()
      const nextUser = data?.user || null
      if (version === versionRef.current) {
        userRef.current = nextUser
        setUser(nextUser)
      }
      return nextUser
    } catch (err) {
      if (version !== versionRef.current) return null
      // Сбрасываем пользователя только при явном 401. Сетевые сбои и 5xx не должны разлогинивать.
      if (err?.status === 401) {
        userRef.current = null
        setUser(null)
      }
      return null
    }
  }, [])

  const updateProfile = useCallback(async (payload) => {
    const data = await api.updateProfile(payload)
    commitUser(data?.user ?? null)
    return data?.user
  }, [commitUser])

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
