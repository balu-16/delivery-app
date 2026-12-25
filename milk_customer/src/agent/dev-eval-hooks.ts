import { router, type Href } from 'expo-router';
import { LogBox, Platform } from 'react-native';
import { loginLocal } from '../auth/session';
import { useCustomer } from '../store/customer';
import { listRegisteredTargets } from '../../store/agentUiStore';
import { buildScreenSnapshot } from './screen-snapshot';

/**
 * Evaluation hooks for the screen-agent comparison harness
 * (docs/audit-evidence/eval). Installed ONLY in a development web build
 * started with EXPO_PUBLIC_AGENT_EVAL=1 and EXPO_PUBLIC_AUTH_MODE=local —
 * never in a release build (__DEV__ is false there) or on a phone.
 * Exposes local sign-in, navigation and the exact snapshot the agent sends.
 */
export function installAgentEvalHooks(): void {
  if (!__DEV__ || Platform.OS !== 'web' || process.env.EXPO_PUBLIC_AGENT_EVAL !== '1') return;
  // Dev-only warning toasts would otherwise appear in captured screenshots.
  LogBox.ignoreAllLogs(true);
  (globalThis as unknown as { __miloEval?: unknown }).__miloEval = {
    signIn: async (subject = 'eval-customer') => {
      await loginLocal(subject);
      await useCustomer.getState().initialize();
    },
    snapshot: (route: string) => buildScreenSnapshot(route),
    navigate: (route: string) => router.navigate(route as Href),
    targets: () => listRegisteredTargets().map((entry) => [entry.id, entry.route]),
  };
}
