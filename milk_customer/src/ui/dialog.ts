import { create } from 'zustand';

/**
 * In-app confirmation dialogs (replaces native `Alert.alert`).
 *
 * Native alerts are invisible to the screen agent: after it taps "Delete"
 * it could not see — or report — the confirmation that popped up. Dialogs
 * shown through this API render in DialogHost, whose buttons register as
 * agent targets `dialog.<style>:<slug>`. Every non-cancel button matches the
 * sensitive deny-list (`^dialog\.(?!cancel:)`), so the agent can see and
 * explain the dialog but the human always makes the final choice.
 * The signature mirrors Alert.alert for drop-in use.
 */

export type DialogButtonStyle = 'default' | 'cancel' | 'destructive';
export interface DialogButton {
  text: string;
  style?: DialogButtonStyle;
  onPress?: () => void;
}
export interface DialogRequest {
  id: number;
  title: string;
  message?: string;
  buttons: DialogButton[];
}

interface DialogState {
  queue: DialogRequest[];
  close: (id: number) => void;
}

let nextId = 1;

export const useDialogStore = create<DialogState>()((set) => ({
  queue: [],
  close: (id) => set((state) => ({ queue: state.queue.filter((item) => item.id !== id) })),
}));

/** Show a confirmation dialog (FIFO; one visible at a time). */
export function showDialog(title: string, message?: string, buttons?: DialogButton[]): void {
  const request: DialogRequest = {
    id: nextId++,
    title,
    ...(message ? { message } : {}),
    buttons: buttons?.length ? buttons : [{ text: 'OK', style: 'default' }],
  };
  useDialogStore.setState((state) => ({ queue: [...state.queue, request] }));
}

/** Stable agent id for a dialog button. */
export function dialogButtonId(button: DialogButton): string {
  const slug = button.text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'button';
  return `dialog.${button.style ?? 'default'}:${slug}`;
}
