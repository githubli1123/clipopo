import type { ResultEnvelope } from '@clipopo/shared';
import type { AuthLoginInput, AuthRegisterInput, DesktopAuthState } from '../../../shared/ipc.js';
import { requireBridge, runAuthEnvelopeAction } from './clipopoAppActions.js';

export interface AuthActionHandlers {
  readonly register: (input: AuthRegisterInput) => Promise<boolean>;
  readonly login: (input: AuthLoginInput) => Promise<boolean>;
  readonly loginWithProfile: (profileId: string) => Promise<boolean>;
}

/** auth 域回调工厂：注册/登录/切换账号共享同一条 envelope 处理管线。 */
export function createAuthActionHandlers(deps: {
  readonly setAuthState: (state: DesktopAuthState) => void;
  readonly refreshAll: () => Promise<void>;
  readonly showToast: (message: string) => void;
}): AuthActionHandlers {
  const run = (
    action: () => Promise<ResultEnvelope<DesktopAuthState>>,
    successPrefix: string,
  ): Promise<boolean> => runAuthEnvelopeAction({ action, ...deps, successPrefix });

  return {
    register: (input) => run(() => requireBridge().register(input), '已注册并登录：'),
    login: (input) => run(() => requireBridge().login(input), '已登录：'),
    loginWithProfile: (profileId) =>
      run(() => requireBridge().loginWithProfile(profileId), '已切换账号：'),
  };
}
