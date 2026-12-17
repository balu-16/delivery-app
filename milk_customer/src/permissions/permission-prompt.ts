import { Alert } from 'react-native';

/**
 * VX2: themed permission prompts. A host component (PermissionPromptHost,
 * mounted in the root layout) registers a presenter that renders the
 * DairyDirect-themed card. Until/unless a host is mounted, calls fall back
 * to the previous Alert.alert behaviour verbatim (keeps unit tests and
 * any host-less surface working). Requests are FIFO-queued so sequential
 * flows (post-login onboarding) keep their order, and unregistering
 * resolves every pending request `false` so no caller can hang.
 */
export type PermissionPromptRequest = {
  title: string;
  message: string;
  allowLabel: string;
  declineLabel: string;
  icon?: string;
  variant?: 'permission' | 'settings' | 'destructive';
};

type Presenter = (req: PermissionPromptRequest) => Promise<boolean>;

let presenter: Presenter | null = null;
const queue: Array<{ req: PermissionPromptRequest; resolve: (value: boolean) => void }> = [];
let active = false;
let activeItem: { req: PermissionPromptRequest; resolve: (value: boolean) => void } | null = null;

export function registerPermissionPresenter(next: Presenter): void {
  presenter = next;
  void pump();
}

export function unregisterPermissionPresenter(): void {
  presenter = null;
  // VX6: also resolve the ACTIVE request — its promise lives in the
  // unmounting host's state, so without this the caller hangs forever
  // and `active` stays wedged for every future prompt.
  if (activeItem) {
    activeItem.resolve(false);
    activeItem = null;
  }
  active = false;
  while (queue.length) queue.shift()?.resolve(false);
}

async function pump(): Promise<void> {
  if (active || !presenter || !queue.length) return;
  active = true;
  const item = queue.shift()!;
  activeItem = item;
  try {
    item.resolve(await presenter(item.req));
  } catch {
    item.resolve(false);
  }
  if (activeItem === item) {
    activeItem = null;
    active = false;
    void pump();
  }
  // VX6b: a stale pump (unregistered while awaiting the presenter) must NOT
  // touch active/activeItem — unregister already reset state, and a newer
  // host may since have started its own presentation under active=true.
}

export function confirmPermission(req: PermissionPromptRequest): Promise<boolean> {
  if (!presenter) {
    return new Promise(resolve => {
      Alert.alert(req.title, req.message, [
        { text: req.declineLabel, style: 'cancel', onPress: () => resolve(false) },
        { text: req.allowLabel, onPress: () => resolve(true) },
      ]);
    });
  }
  return new Promise(resolve => {
    queue.push({ req, resolve });
    void pump();
  });
}
