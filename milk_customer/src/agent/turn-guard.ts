/**
 * Single guard shared by text send and voice turns, so a spoken turn is
 * accepted or rejected under exactly the same thread conditions as a typed
 * one (in-flight run, archived thread, overlong text, unrecovered cart
 * update). Returns the rejection reason, or null when the turn may proceed.
 * Kept free of native imports so it can be unit-tested directly.
 */
export type AgentTurnBlocker = 'busy' | 'archived' | 'tooLong' | 'cartBusy';

export function agentTurnBlocker(input: {
  text: string; streaming: boolean; busy: boolean; threadStatus?: string;
  maxMessageChars: number; cardStorageReady: boolean; choiceStorageReady: boolean;
  pendingCardAction: boolean; pendingChoice: boolean;
}): AgentTurnBlocker | null {
  if (input.threadStatus === 'archived') return 'archived';
  if (input.streaming || input.busy) return 'busy';
  if (input.text.trim().length > input.maxMessageChars) return 'tooLong';
  if (!input.cardStorageReady || !input.choiceStorageReady || input.pendingCardAction || input.pendingChoice) return 'cartBusy';
  return null;
}
