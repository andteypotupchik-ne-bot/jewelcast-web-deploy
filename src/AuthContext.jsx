import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import { resetViewerSessionState } from './store'

const AuthContext = createContext(null)
const AUTH_CHANNEL_NAME = 'jewelcast-auth'
const AUTH_STORAGE_KEY = 'jc_auth_event'
const ACTIVITY_REFRESH_MIN_MS = 15_000

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined)
  const versionRef = useRef(0)
  const userRef = useRef(undefined)
  const tabIdRef = useRef(`tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`)
  const channelRef = useRef(null)
  const refreshRef = useRef(null)
  const emitAuthEventRef = useRef(null)
  const lastActivityRefreshRef = useRef(0)
  const activityInFlightRef = useRef(false)

  const applyUser = useCallback((nextUser) => {
    userRef.current = nextUser
    setUser(nextUser)
  }, [])

  const emitAuthEvent = useCallback((type, extra = {}) => {
    const payload = { type, tabId: tabIdRef.current, at: Date.now(), ...extra }
    const channel = channelRef.current
    if (channel) {
      try {
        channel.postMessage(payload)
        return
      } catch {
        // Если BroadcastChannel недоступен в рантайме, используем storage-событие.
      }
    }
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(payload))
    } catch {
      // localStorage может быть недоступен (приватный режим/запрет) — синхронизация не критична.
    }
  }, [])
  emitAuthEventRef.current = emitAuthEvent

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
      const wasLoggedIn = Boolean(userRef.current)
      if (wasLoggedIn) {
        try {
          sessionStorage.setItem('jc_auth_notice', 'session_ended')
        } catch {
          // sessionStorage недоступен — уведомление просто не покажем.
        }
      }
      resetViewerSessionState()
      // Отменяем результаты уже летящих me()/refresh(), чтобы они не вернули пользователя после 401.
      versionRef.current += 1
      userRef.current = null
      setUser(null)
      if (wasLoggedIn) emitAuthEventRef.current?.('logout', { reason: 'expired' })
    }
    window.addEventListener('jc:unauthorized', handleUnauthorized)
    return () => window.removeEventListener('jc:unauthorized', handleUnauthorized)
  }, [])

  const login = useCallback(async (email, password, captcha = {}) => {
    const data = await api.login({ email, password, ...captcha })
    if (data?.twoFactorRequired) return data
    commitUser(data?.user ?? null)
    emitAuthEvent('login')
    return data?.user
  }, [commitUser, emitAuthEvent])

  const verifyTwoFactor = useCallback(async ({ challengeToken, code }) => {
    const data = await api.verifyTwoFactor({ challengeToken, code })
    commitUser(data?.user ?? null)
    emitAuthEvent('verify')
    return data
  }, [commitUser, emitAuthEvent])

  const register = useCallback(async (payload) => {
    const data = await api.register(payload)
    if (data?.registrationVerificationRequired) return data
    commitUser(data?.user ?? null)
    emitAuthEvent('register')
    return data?.user
  }, [commitUser, emitAuthEvent])

  const verifyRegistration = useCallback(async ({ pendingToken, code }) => {
    const data = await api.verifyRegistration({ pendingToken, code })
    commitUser(data?.user ?? null)
    emitAuthEvent('verify')
    return data
  }, [commitUser, emitAuthEvent])

  const logout = useCallback(async () => {
    versionRef.current += 1
    await api.logout().catch(() => {})
    commitUser(null)
    emitAuthEvent('logout')
  }, [commitUser, emitAuthEvent])

  const refresh = useCallback(async (options = {}) => {
    const version = ++versionRef.current
    try {
      const data = await api.me()
      const nextUser = data?.user || null
      if (version === versionRef.current) {
        const previous = userRef.current
        if (!nextUser || (previous && nextUser && previous.id !== nextUser.id)) {
          resetViewerSessionState()
        }
        userRef.current = nextUser
        setUser(nextUser)
        if (nextUser && options.broadcast !== false) emitAuthEvent('refresh')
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
  }, [emitAuthEvent])
  refreshRef.current = refresh

  const updateProfile = useCallback(async (payload) => {
    const data = await api.updateProfile(payload)
    commitUser(data?.user ?? null)
    emitAuthEvent('update')
    return data?.user
  }, [commitUser, emitAuthEvent])

  // Синхронизация между вкладками: BroadcastChannel, а при его отсутствии — storage-событие.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const handleRemoteEvent = (payload) => {
      if (!payload || typeof payload !== 'object') return
      if (payload.tabId && payload.tabId === tabIdRef.current) return
      const type = payload.type
      if (type === 'logout') {
        const wasLoggedIn = Boolean(userRef.current)
        if (payload.reason === 'expired' && wasLoggedIn) {
          try {
            sessionStorage.setItem('jc_auth_notice', 'session_ended')
          } catch {
            // ignore
          }
        }
        resetViewerSessionState()
        versionRef.current += 1
        userRef.current = null
        setUser(null)
        return
      }
      if (type === 'login' || type === 'register' || type === 'verify' || type === 'update' || type === 'refresh') {
        Promise.resolve(refreshRef.current?.({ broadcast: false })).catch(() => {})
      }
    }

    let channel = null
    if (typeof BroadcastChannel === 'function') {
      try {
        channel = new BroadcastChannel(AUTH_CHANNEL_NAME)
      } catch {
        channel = null
      }
    }
    channelRef.current = channel
    if (channel) {
      channel.onmessage = (event) => handleRemoteEvent(event?.data)
    }
    const handleStorage = (event) => {
      if (channel) return
      if (event.key !== AUTH_STORAGE_KEY || !event.newValue) return
      try {
        handleRemoteEvent(JSON.parse(event.newValue))
      } catch {
        // ignore malformed events
      }
    }
    window.addEventListener('storage', handleStorage)

    return () => {
      window.removeEventListener('storage', handleStorage)
      if (channel) {
        try {
          channel.onmessage = null
          channel.close()
        } catch {
          // ignore
        }
      }
      if (channelRef.current === channel) channelRef.current = null
    }
  }, [])

  // Аккуратное обновление сессии при возвращении на вкладку (не чаще раза в 15 секунд).
  const loggedIn = Boolean(user)
  useEffect(() => {
    if (!loggedIn || typeof window === 'undefined') return undefined
    let disposed = false
    const maybeRefresh = () => {
      if (disposed || activityInFlightRef.current) return
      if (!userRef.current) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      const now = Date.now()
      if (now - lastActivityRefreshRef.current < ACTIVITY_REFRESH_MIN_MS) return
      lastActivityRefreshRef.current = now
      activityInFlightRef.current = true
      Promise.resolve(refreshRef.current?.({ broadcast: false }))
        .catch(() => {})
        .finally(() => {
          activityInFlightRef.current = false
        })
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') maybeRefresh()
    }
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('focus', maybeRefresh)
    window.addEventListener('online', maybeRefresh)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('focus', maybeRefresh)
      window.removeEventListener('online', maybeRefresh)
    }
  }, [loggedIn])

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
