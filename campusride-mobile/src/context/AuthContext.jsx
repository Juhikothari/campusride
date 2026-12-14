import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { ActivityIndicator, View, Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SplashScreen from 'expo-splash-screen';
import * as api from '../services/api';
import { registerForPushNotificationsAsync } from '../services/pushNotification';
import { disconnectGlobalSocket } from '../hooks/useSocket';
import { colors } from '../theme';

const AuthContext = createContext(null);

export const getDeviceId = async () => {
  try {
    let id = await AsyncStorage.getItem('@cr_device_id');
    if (!id) {
      id = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 9);
      await AsyncStorage.setItem('@cr_device_id', id);
    }
    return id;
  } catch {
    return 'dev_' + Date.now().toString(36);
  }
};

function extractRestrictionFromUser(u) {
  if (!u) return null;
  if (u.blocked || u.isBlocked) {
    return {
      status: 'blocked',
      reason: u.blockReason || 'This account has been blocked by administrators.',
      until: null,
    };
  }
  if (u.suspended) {
    return {
      status: 'suspended',
      reason: u.suspensionReason || 'Your account is currently suspended from HOGO.',
      until: u.suspendedUntil || null,
    };
  }
  return null;
}

export function AuthProvider({ children }) {
  const [user, setUserState] = useState(null);
  const [accountRestriction, setAccountRestriction] = useState(null);
  const [profileHydrated, setProfileHydrated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [initDone, setInitDone] = useState(false);

  const saveAuth = async ({ token, refreshToken, user: nextUser }) => {
    if (token) await api.setToken(token);
    if (refreshToken) await api.setRefreshToken(refreshToken);
    if (nextUser) await api.setUser(nextUser);
    const restr = extractRestrictionFromUser(nextUser);
    setAccountRestriction(restr);
    if (restr) {
      api.setStoredAccountRestriction(restr).catch(() => {});
    }
    setUserState(nextUser);
    if (nextUser && (nextUser.email || nextUser.college)) {
      setProfileHydrated(true);
    }
  };

  const logout = useCallback(() => {
    // 1. Immediately reset state so UI switches to Login screen with ZERO delay
    setAccountRestriction(null);
    setUserState(null);
    setProfileHydrated(false);
    disconnectGlobalSocket();

    // 2. Perform all cleanup & unregistration asynchronously in background
    (async () => {
      try {
        await Promise.all([
          api.removeToken().catch(() => {}),
          api.removeRefreshToken().catch(() => {}),
          api.removeUser().catch(() => {}),
          api.clearStoredAccountRestriction().catch(() => {}),
          AsyncStorage.removeItem('@last_handled_notif_response_id').catch(() => {}),
          AsyncStorage.removeItem('@user_registered_vehicles_list').catch(() => {}),
        ]);
        api.unregisterPushToken().catch(() => {});
        api.logout().catch(() => {});
      } catch (_) {}
    })();
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const u = await api.getMe();
      if (u && (u._id || u.id)) {
        const restr = extractRestrictionFromUser(u);
        setAccountRestriction(restr);
        if (restr) {
          api.setStoredAccountRestriction(restr).catch(() => {});
        } else {
          api.clearStoredAccountRestriction().catch(() => {});
        }
        await api.setUser(u);
        setUserState(u);
        setProfileHydrated(true);
        return u;
      }
    } catch (e) {
      if (e.status === 403 && (e.suspended || e.blocked)) {
        const restr = {
          status: e.blocked ? 'blocked' : 'suspended',
          reason: e.suspensionReason || e.message,
          until: e.suspendedUntil || null,
        };
        setAccountRestriction(restr);
        api.setStoredAccountRestriction(restr).catch(() => {});
      } else if (e.status === 401) {
        logout();
      } else {
        console.log('Refresh user note:', e.message);
      }
    }
    return null;
  }, [logout]);

  const loginUser = async (email, password, options = {}) => {
    setLoading(true);
    try {
      const deviceId = await getDeviceId();
      const data = await api.login({ email, password, deviceId, ...options });
      await saveAuth(data);
      api.clearStoredAccountRestriction().catch(() => {});
      try {
        const fullUser = await api.getMe();
        if (fullUser && (fullUser._id || fullUser.id)) {
          await api.setUser(fullUser);
          setAccountRestriction(extractRestrictionFromUser(fullUser));
          setUserState(fullUser);
          setProfileHydrated(true);
        }
      } catch (err) {
        if (err.status === 403 && (err.suspended || err.blocked)) {
          const restr = {
            status: err.blocked ? 'blocked' : 'suspended',
            reason: err.suspensionReason || err.message,
            until: err.suspendedUntil || null,
          };
          setAccountRestriction(restr);
          api.setStoredAccountRestriction(restr).catch(() => {});
        }
      }
      return data;
    } catch (err) {
      if (err.status === 403 && (err.suspended || err.blocked)) {
        const restr = {
          status: err.blocked ? 'blocked' : 'suspended',
          reason: err.suspensionReason || err.message,
          until: err.suspendedUntil || null,
        };
        setAccountRestriction(restr);
        api.setStoredAccountRestriction(restr).catch(() => {});
      }
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const registerUser = async (fields) => {
    setLoading(true);
    try {
      const deviceId = await getDeviceId();
      const data = await api.register({ ...fields, deviceId });
      await saveAuth(data);
      setProfileHydrated(true);
      return data;
    } finally {
      setLoading(false);
    }
  };

  // Listen to 403 suspension/block events anywhere in the app
  useEffect(() => {
    return api.subscribeAccountRestriction((restr) => {
      if (restr) {
        setAccountRestriction(restr);
        api.setStoredAccountRestriction(restr).catch(() => {});
      }
    });
  }, []);

  // Listen to silent-refresh session expiry events
  useEffect(() => {
    return api.subscribeSessionExpired(() => {
      logout();
    });
  }, [logout]);

  // Hydrate persisted session immediately on mount and verify asynchronously without spurious logouts
  useEffect(() => {
    let isMounted = true;

    (async () => {
      try {
        // Purge any legacy plaintext credentials/PII/restriction reason from AsyncStorage BEFORE any auth call
        const purgeOk = await api.purgeLegacyPlaintextCredentials().catch(() => false);
        if (!purgeOk) {
          if (isMounted) setUserState(null);
          return;
        }

        const [token, cachedUser, cachedRestriction] = await Promise.all([
          api.getToken().catch(() => ''),
          api.getUser().catch(() => null),
          api.getStoredAccountRestriction().catch(() => null),
        ]);

        if (token) {
          // Immediately hydrate persisted minimal user & { status, until } restriction state so cold Render wakeup doesn't flash Login
          if (cachedUser && isMounted) {
            setUserState(cachedUser);
            setAccountRestriction(cachedRestriction || extractRestrictionFromUser(cachedUser));
          } else if (cachedRestriction && isMounted) {
            setAccountRestriction(cachedRestriction);
          }

          if (cachedUser || cachedRestriction) {
            setInitDone(true);
          }

          // Verify/refresh session cleanly with backend
          try {
            const u = await api.getMe();
            if (u && (u._id || u.id) && isMounted) {
              const restr = extractRestrictionFromUser(u);
              setAccountRestriction(restr);
              if (restr) {
                api.setStoredAccountRestriction(restr).catch(() => {});
              } else {
                api.clearStoredAccountRestriction().catch(() => {});
              }
              await api.setUser(u);
              setUserState(u);
              setProfileHydrated(true);
            } else if (isMounted && !cachedUser) {
              logout();
            }
          } catch (e) {
            console.log('Session verification check:', e.status || 'network', e.message);
            if (!isMounted) return;
            if (e.status === 401) {
              // Explicit token rejection / SESSION_REPLACED / deleted account
              logout();
            } else if (e.status === 403 && (e.suspended || e.blocked)) {
              const restr = {
                status: e.blocked ? 'blocked' : 'suspended',
                reason: e.suspensionReason || e.message,
                until: e.suspendedUntil || null,
              };
              setAccountRestriction(restr);
              api.setStoredAccountRestriction(restr).catch(() => {});
              if (!cachedUser) setUserState({ suspended: !e.blocked, blocked: !!e.blocked });
            } else if (cachedUser) {
              // Network timeout / Render cold start: keep user signed in with minimal non-PII cache until hydrated
              setUserState(cachedUser);
            }
          }
        } else {
          if (cachedRestriction && isMounted) {
            setAccountRestriction(cachedRestriction);
          }
          if (cachedUser) {
            await api.removeUser().catch(() => {});
          }
          if (isMounted) setUserState(null);
        }
      } catch (err) {
        console.log('Auth initialization error:', err);
      } finally {
        if (isMounted) {
          setInitDone(true);
          SplashScreen.hideAsync().catch(() => {});
        }
      }
    })();

    return () => {
      isMounted = false;
    };
  }, [logout]);

  useEffect(() => {
    if ((user?._id || user?.id) && !accountRestriction && !user?.suspended && !user?.blocked && !user?.isBlocked) {
      registerForPushNotificationsAsync(user?._id || user?.id).catch(() => {});
    }
  }, [user?._id, user?.id, accountRestriction, user?.suspended, user?.blocked, user?.isBlocked]);

  return (
    <AuthContext.Provider value={{ user, accountRestriction, profileHydrated, loading, initDone, loginUser, registerUser, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
