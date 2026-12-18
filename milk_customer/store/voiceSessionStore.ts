import { create } from 'zustand';
import { orbVisualFor, type OrbVisual, type VoiceState } from '@/src/agent/voice';

export type { VoiceState };

export interface CowRingVisual extends OrbVisual {
  /** Ring is shown at all (hidden only when the voice session is idle). */
  visible: boolean;
}

/**
 * Single source of truth for the ring drawn around the TabBar centre cow.
 * Delegates motion to `orbVisualFor` (the same mapping the chat MiloOrb
 * uses) so the cow ring and the chat orb can never drift apart:
 * standby = faint still ring (wake word armed), listening = slow breathe
 * + pulse, thinking = fast orbit, waking/speaking = fast pulse + orbit,
 * error = risen but dimmed/still. Chat orb rendering is unchanged.
 */
export function cowRingFor(state: VoiceState): CowRingVisual {
  return { ...orbVisualFor(state), visible: state !== 'idle' };
}

/** True while a spoken conversation is live (interruptible / stoppable). */
export function isVoiceConversationActive(state: VoiceState): boolean {
  return state === 'waking' || state === 'listening' || state === 'thinking' || state === 'speaking';
}

export interface VoiceSessionState {
  voiceState: VoiceState;
  /** Mirrors the owning controller's active flag (standby counts active). */
  active: boolean;
  interim: string;
  /**
   * Cow-tap handler registered by the current voice owner (VoiceOverlay
   * in the tabs shell, the agent screen in chat). Tapping the centre cow
   * while a conversation is active calls this (interrupt while
   * waking/thinking/speaking, stop while listening) instead of navigating.
   */
  interrupt: (() => void) | null;
  /**
   * Cow long-press (3s) handler registered by the current voice owner:
   * starts a conversation exactly like the "Hey Milo" wake word.
   */
  wake: (() => void) | null;
  setVoiceState: (voiceState: VoiceState, interim?: string, active?: boolean) => void;
  setInterrupt: (interrupt: (() => void) | null) => void;
  setWake: (wake: (() => void) | null) => void;
  /** Clear the wake handler only if it is still the caller's. */
  clearWake: (wake: (() => void) | null) => void;
  /** Clear the handler only if it is still the caller's (single-owner). */
  clearInterrupt: (interrupt: (() => void) | null) => void;
  reset: () => void;
}

/**
 * VX8-4: shared voice-session mirror. The voice owners (VoiceOverlay over
 * the tabs, the agent screen in chat) publish every state change here so
 * the TabBar centre cow can show its ring on all 5 tab screens without
 * prop drilling through the navigator.
 */
export const useVoiceSessionStore = create<VoiceSessionState>((set, get) => ({
  voiceState: 'idle',
  active: false,
  interim: '',
  interrupt: null,
  wake: null,
  setVoiceState: (voiceState, interim = '', active) =>
    set({ voiceState, interim, ...(active === undefined ? {} : { active }) }),
  setInterrupt: (interrupt) => set({ interrupt }),
  clearInterrupt: (interrupt) => {
    if (get().interrupt === interrupt) set({ interrupt: null });
  },
  setWake: (wake) => set({ wake }),
  clearWake: (wake) => {
    if (get().wake === wake) set({ wake: null });
  },
  reset: () => set({ voiceState: 'idle', active: false, interim: '', interrupt: null, wake: null }),
}));
