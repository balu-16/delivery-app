/// <reference types="jest" />
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Animated } from 'react-native';
import { TabBar } from '../components/navigation/TabBar';
import { useVoiceSessionStore } from '../store/voiceSessionStore';

jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: { View },
    useSharedValue: (value: number) => React.useRef({ value }).current,
    useAnimatedStyle: (callback: () => unknown) => callback(),
    useReducedMotion: () => true,
    withTiming: (value: number) => value,
    withSpring: (value: number) => value,
    withSequence: (...values: number[]) => values[values.length - 1],
    withRepeat: (value: number) => value,
    cancelAnimation: () => undefined,
    Easing: { quad: 1, inOut: 1, ease: 1, linear: 1, out: () => 1 },
  };
});
jest.mock('../hooks/useMotionEnabled', () => ({ useMotionEnabled: () => false }));
jest.mock('../components/animations/PressableScale', () => {
  const React = require('react');
  const { Pressable } = require('react-native');
  return {
    PressableScale: ({ children, onPress, style: _style, ...rest }: { children?: React.ReactNode; onPress?: () => void; style?: unknown }) =>
      React.createElement(Pressable, { onPress, ...rest }, children),
  };
});
jest.mock('../components/layout/GrassBand', () => ({ GrassBand: () => null }));
jest.mock('expo-linear-gradient', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { LinearGradient: (props: never) => React.createElement(View, props) };
});
jest.mock('expo-image', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { Image: (props: never) => React.createElement(View, props) };
});
jest.mock('@expo/vector-icons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return { Ionicons: (props: { name?: string }) => React.createElement(Text, null, props.name ?? '') };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../src/store/customer', () => {
  const mockState = { cart: { lines: [] as never[] } };
  const useCustomer = (selector?: (state: typeof mockState) => unknown) => (selector ? selector(mockState) : mockState);
  useCustomer.getState = () => mockState;
  return { useCustomer };
});
jest.mock('../utils/haptics', () => ({ selectionFeedback: jest.fn() }));

const routes = [
  { key: 'home-k', name: 'home' },
  { key: 'products-k', name: 'products' },
  { key: 'my-dairy-k', name: 'my-dairy' },
  { key: 'cart-k', name: 'cart' },
  { key: 'profile-k', name: 'profile' },
];

async function renderTabBar(index = 0) {
  const navigateToTab = jest.fn();
  const props = {
    state: { index, routes },
    position: new Animated.Value(index),
    navigateToTab,
    brushX: { value: 0 },
    brushStrength: { value: 0 },
  } as unknown as React.ComponentProps<typeof TabBar>;
  const view = await render(<TabBar {...props} />);
  return { navigateToTab, view };
}

beforeEach(() => {
  jest.clearAllMocks();
  useVoiceSessionStore.getState().reset();
});

test('VX8-4: idle shows no cow ring and the cow tap navigates to My Dairy', async () => {
  const { navigateToTab } = await renderTabBar(0);
  expect(screen.queryByTestId('cow-voice-ring')).toBeNull();
  fireEvent.press(screen.getByTestId('center-cow-tab'));
  expect(navigateToTab).toHaveBeenCalledWith('my-dairy-k');
});

test.each(['standby', 'error'] as const)(
  'VX8-4: %s shows the cow ring but the tap still navigates (not a live conversation)',
  async (state) => {
    useVoiceSessionStore.getState().setVoiceState(state, '', state === 'standby');
    useVoiceSessionStore.getState().setInterrupt(jest.fn());
    const { navigateToTab } = await renderTabBar(0);
    expect(screen.getByTestId('cow-voice-ring')).toBeTruthy();
    fireEvent.press(screen.getByTestId('center-cow-tab'));
    expect(navigateToTab).toHaveBeenCalledWith('my-dairy-k');
  },
);

test.each(['waking', 'listening', 'thinking', 'speaking'] as const)(
  'VX8-4: %s shows the cow ring and cow tap interrupts instead of navigating',
  async (state) => {
    const interrupt = jest.fn();
    useVoiceSessionStore.getState().setVoiceState(state, '', true);
    useVoiceSessionStore.getState().setInterrupt(interrupt);
    const { navigateToTab } = await renderTabBar(0);
    expect(screen.getByTestId('cow-voice-ring')).toBeTruthy();
    expect(screen.getByLabelText('Interrupt Milo')).toBeTruthy();
    fireEvent.press(screen.getByTestId('center-cow-tab'));
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(navigateToTab).not.toHaveBeenCalled();
  },
);

test('cow long-press (3s) wakes Milo like the wake word when idle', async () => {
  const wake = jest.fn();
  useVoiceSessionStore.getState().setWake(wake);
  await renderTabBar(0);
  fireEvent(screen.getByTestId('center-cow-tab'), 'onLongPress');
  expect(wake).toHaveBeenCalledTimes(1);
});

test('cow long-press is a no-op while a voice conversation is active', async () => {
  const wake = jest.fn();
  useVoiceSessionStore.getState().setVoiceState('listening', '', true);
  useVoiceSessionStore.getState().setWake(wake);
  await renderTabBar(0);
  fireEvent(screen.getByTestId('center-cow-tab'), 'onLongPress');
  expect(wake).not.toHaveBeenCalled();
});

test('VX8-4: ring is present from every tab position (all 5 tab screens share the TabBar)', async () => {
  useVoiceSessionStore.getState().setVoiceState('speaking', '', true);
  for (let index = 0; index < 5; index += 1) {
    const { view } = await renderTabBar(index);
    expect(screen.getByTestId('cow-voice-ring')).toBeTruthy();
    await view.unmount();
  }
});
