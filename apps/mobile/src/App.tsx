import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import type { Session } from './api';
import { getSession, saveSession } from './session';
import { Login } from './screens/Login';
import { message, s, usePalette } from './ui';
import { Workspace } from './Workspace';

export default function App() {
  const c = usePalette();
  const [session, setSession] = useState<Session | null>();
  const [error, setError] = useState('');
  useEffect(() => {
    void getSession()
      .then(setSession)
      .catch((e: unknown) => {
        setError(message(e));
        setSession(null);
      });
  }, []);
  const logout = useCallback((reason = '') => {
    setSession(undefined);
    setError(reason);
    void saveSession(null)
      .catch((e: unknown) => setError('未能从系统安全存储清除账号，' + message(e)))
      .finally(() => setSession(null));
  }, []);
  return (
    <SafeAreaProvider>
      <StatusBar style="auto" />
      <SafeAreaView style={[s.flex, { backgroundColor: c.paper }]}>
        {session === undefined ? (
          <ActivityIndicator color={c.accent} />
        ) : session ? (
          <Workspace key={session.device.id} session={session} onLogout={logout} />
        ) : (
          <Login initialError={error} onLogin={setSession} />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
