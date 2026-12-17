/// <reference types="jest" />
import { fireEvent, render, screen } from '@testing-library/react-native';
import { MiloOrb } from '../components/connected/MiloOrb';
import type { VoiceState } from '../src/agent/voice';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

describe('MiloOrb (M4)', () => {
  test.each(['waking', 'listening', 'thinking', 'speaking', 'error'] as VoiceState[])(
    'renders in %s and the tap reaches the interrupt handler',
    async state => {
      const onPress = jest.fn();
      await render(<MiloOrb state={state} accessibilityLabel="Say Hey Milo" onPress={onPress} />);
      fireEvent.press(screen.getByLabelText('Say Hey Milo'));
      expect(onPress).toHaveBeenCalledTimes(1);
    },
  );

  test('is fully invisible at rest (idle/standby render nothing)', async () => {
    for (const state of ['idle', 'standby'] as VoiceState[]) {
      const onPress = jest.fn();
      const view = await render(<MiloOrb state={state} accessibilityLabel="Say Hey Milo" onPress={onPress} />);
      expect(screen.queryByLabelText('Say Hey Milo')).toBeNull();
      await view.unmount();
    }
  });

  test('shows the status label while active and hides it at idle', async () => {
    const view = await render(<MiloOrb state="listening" label="Listening… speak now" accessibilityLabel="Milo" />);
    expect(screen.getByText('Listening… speak now')).toBeTruthy();
    await view.rerender(<MiloOrb state="idle" label="Listening… speak now" accessibilityLabel="Milo" />);
    expect(screen.queryByText('Listening… speak now')).toBeNull();
  });

  test('the standby hint label is hidden at rest (orb invisible until wake)', async () => {
    await render(<MiloOrb state="standby" label="Say “Hey Milo” or tap the dot" accessibilityLabel="Milo" />);
    expect(screen.queryByText('Say “Hey Milo” or tap the dot')).toBeNull();
    // REWORK-4: nothing renders at rest — no dot over the composer, no
    // placeholder-covering ghost. Wake is via the mic button / wake word.
    expect(screen.queryByLabelText('Milo')).toBeNull();
  });
});
