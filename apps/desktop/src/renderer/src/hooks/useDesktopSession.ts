import { useCallback, useEffect, useRef, useState } from 'react';
import type { ResultEnvelope } from '@clipopo/shared';
import type { DesktopAuthState, SavedAuthProfileDto } from '../../../shared/ipc.js';
import { normalizeServerUrl } from '../utils/account.js';
import { useInterruptedDrafts } from './useInterruptedDrafts.js';
import {
  executeDeleteAuthProfile,
  executeLogout,
  requireBridge,
  runEnvelopeBoolAction,
  toErrorMessage,
  type ClipopoAppState,
} from './clipopoAppActions.js';

export function useDesktopSession() {
  const [authState, setAuthState] = useState<DesktopAuthState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<DesktopAuthState | null>(null);

  const changeAccount = useCallback((state: DesktopAuthState | null) => {
    active.current = state;
    setAuthState(state);
    setError(null);
  }, []);

  const restore = useCallback(
    async (signal?: AbortSignal) => {
      changeAccount(null);
      try {
        const result = await requireBridge().getAuthState();
        if (signal?.aborted) return;
        if (!result.ok) throw new Error(result.error.message);
        changeAccount(result.value);
      } catch (err: unknown) {
        if (!signal?.aborted) setError(toErrorMessage(err, '无法读取登录状态'));
      }
    },
    [changeAccount],
  );

  useEffect(() => {
    const controller = new AbortController();
    void restore(controller.signal);
    return () => controller.abort();
  }, [restore]);

  const accountKey =
    authState?.authenticated && authState.user
      ? JSON.stringify([normalizeServerUrl(authState.serverUrl), authState.user.id])
      : null;

  const { source, pending, dismiss, storageError, keepDraft } = useInterruptedDrafts(accountKey);

  // Ignore late poll results from the previous workspace, including a logout and
  // a subsequent sign-in to the same account.
  const checkSession = useCallback(
    (state: DesktopAuthState) => {
      if (active.current !== authState) return false;
      if (
        state.authenticated &&
        state.serverUrl === authState?.serverUrl &&
        state.user?.id === authState?.user?.id
      )
        return true;
      keepDraft();
      changeAccount(state);
      return false;
    },
    [authState, changeAccount, keepDraft],
  );

  return {
    accountKey,
    authState,
    error,
    restore,
    changeAccount,
    checkSession,
    source,
    pending,
    storageError,
    dismiss,
  };
}

export type DesktopSession = ReturnType<typeof useDesktopSession>;

export function useAccountActions(
  session: DesktopSession,
  showMessage: (message: string) => void,
): Pick<
  ClipopoAppState,
  'authProfiles' | 'login' | 'register' | 'loginWithProfile' | 'deleteAuthProfile' | 'logout'
> {
  const [authProfiles, setProfiles] = useState<SavedAuthProfileDto[]>([]);
  const refreshProfiles = useCallback(async () => {
    const result = await requireBridge().listAuthProfiles();
    if (!result.ok) throw new Error(result.error.message);
    setProfiles(result.value);
  }, []);
  useEffect(() => {
    void refreshProfiles().catch((err: unknown) =>
      showMessage(toErrorMessage(err, '无法读取已保存的账号')),
    );
  }, [refreshProfiles, session.authState, showMessage]);

  const authenticate = (action: () => Promise<ResultEnvelope<DesktopAuthState>>) =>
    runEnvelopeBoolAction(action, session.changeAccount, showMessage);

  return {
    authProfiles,
    register: (input) => authenticate(() => requireBridge().register(input)),
    login: (input) => authenticate(() => requireBridge().login(input)),
    loginWithProfile: (id) => authenticate(() => requireBridge().loginWithProfile(id)),
    deleteAuthProfile: (profileId) =>
      executeDeleteAuthProfile({
        bridge: requireBridge(),
        profileId,
        refreshAll: refreshProfiles,
        showToast: showMessage,
      }),
    logout: () =>
      executeLogout({
        bridge: requireBridge(),
        refreshAll: session.restore,
        showToast: showMessage,
      }),
  };
}
