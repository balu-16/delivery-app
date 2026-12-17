/// <reference types="jest" />
import { cowRingFor, isVoiceConversationActive, useVoiceSessionStore } from '../store/voiceSessionStore';
import { orbVisualFor, type VoiceState } from '../src/agent/voice';

beforeEach(() => {
  useVoiceSessionStore.getState().reset();
});

describe('cowRingFor (VX8-4)', () => {
  test('idle hides the ring; every other state shows it', () => {
    expect(cowRingFor('idle').visible).toBe(false);
    for (const state of ['standby', 'waking', 'listening', 'thinking', 'speaking', 'error'] as VoiceState[]) {
      expect(cowRingFor(state).visible).toBe(true);
    }
  });

  test('motion matches orbVisualFor exactly (chat orb and cow ring share one mapping)', () => {
    for (const state of ['idle', 'standby', 'waking', 'listening', 'thinking', 'speaking', 'error'] as VoiceState[]) {
      const { visible: _visible, ...motion } = cowRingFor(state);
      expect(motion).toEqual(orbVisualFor(state));
    }
  });

  test('standby and error are dimmed/still; listening breathes; thinking orbits without pulse', () => {
    expect(cowRingFor('standby')).toMatchObject({ dimmed: true, orbitDurationMs: null, pulseDurationMs: null, breatheDurationMs: null });
    expect(cowRingFor('error')).toMatchObject({ dimmed: true, orbitDurationMs: null, pulseDurationMs: null, breatheDurationMs: null });
    expect(cowRingFor('listening')).toMatchObject({ dimmed: false, pulseDurationMs: 2200, breatheDurationMs: 950 });
    expect(cowRingFor('thinking')).toMatchObject({ orbitDurationMs: 1400, pulseDurationMs: null });
    expect(cowRingFor('speaking')).toMatchObject({ pulseDurationMs: 1500, orbitDurationMs: 2600 });
  });
});

describe('isVoiceConversationActive (VX8-4)', () => {
  test.each(['waking', 'listening', 'thinking', 'speaking'] as VoiceState[])('%s is active', (state) => {
    expect(isVoiceConversationActive(state)).toBe(true);
  });
  test.each(['idle', 'standby', 'error'] as VoiceState[])('%s is not active', (state) => {
    expect(isVoiceConversationActive(state)).toBe(false);
  });
});

describe('useVoiceSessionStore', () => {
  test('publishes state/interim/active and resets to idle', () => {
    const store = useVoiceSessionStore.getState();
    store.setVoiceState('listening', 'add mi', true);
    expect(useVoiceSessionStore.getState()).toMatchObject({ voiceState: 'listening', interim: 'add mi', active: true });
    store.reset();
    expect(useVoiceSessionStore.getState()).toMatchObject({ voiceState: 'idle', interim: '', active: false, interrupt: null });
  });

  test('interrupt handler registers and clears only when still current (single owner)', () => {
    const first = jest.fn();
    const second = jest.fn();
    const store = useVoiceSessionStore.getState();
    store.setInterrupt(first);
    expect(useVoiceSessionStore.getState().interrupt).toBe(first);
    // A stale owner must not clear the newer owner's handler.
    store.clearInterrupt(second);
    expect(useVoiceSessionStore.getState().interrupt).toBe(first);
    store.clearInterrupt(first);
    expect(useVoiceSessionStore.getState().interrupt).toBeNull();
  });
});
