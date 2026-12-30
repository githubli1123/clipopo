import * as SecureStore from 'expo-secure-store';
import { SessionSchema, type Session } from './api';

const SESSION_KEY = 'clipopo.mobile.session';
const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export async function getSession(): Promise<Session | null> {
  const raw = await SecureStore.getItemAsync(SESSION_KEY, options);
  return raw ? SessionSchema.parse(JSON.parse(raw)) : null;
}

export async function saveSession(session: Session | null): Promise<void> {
  if (session) {
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session), options);
  } else {
    await SecureStore.deleteItemAsync(SESSION_KEY, options);
  }
}
