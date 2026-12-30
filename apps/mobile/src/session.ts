import { requireNativeModule } from 'expo';
import { SessionSchema, type Session } from './api';

export const shares = requireNativeModule<{
  getSession(): Promise<string | null>;
  saveSession(raw: string | null): Promise<void>;
  list(): Promise<string>;
  resolve(id: string, duplicateDocId: string | null): Promise<void>;
}>('ClipopoShare');

export async function getSession(): Promise<Session | null> {
  const raw = await shares.getSession();
  return raw ? SessionSchema.parse(JSON.parse(raw)) : null;
}

export async function saveSession(session: Session | null): Promise<void> {
  await shares.saveSession(session ? JSON.stringify(session) : null);
}
