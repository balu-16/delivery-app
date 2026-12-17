/* global jest */

// WA3: findBy* queries default to a 1000ms asyncUtilTimeout, which expires
// under full-suite load on contended machines (flaky onboarding-ui timeouts
// that pass standalone). Give async queries a fair window; assertions unchanged.
const { configure } = require('@testing-library/react-native');
configure({ asyncUtilTimeout: 5000 });

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

// Render the loading UI without a native animation runtime in Jest.
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true, default: { View },
    useSharedValue: value => React.useRef({ value }).current,
    useAnimatedStyle: callback => callback(),
    useReducedMotion: () => true,
    withRepeat: value => value, withTiming: value => value,
    cancelAnimation: () => {}, Easing: { quad: value => value, inOut: value => value },
  };
});

jest.mock('expo-router', () => {
  const router = {
    push: jest.fn(),
    replace: jest.fn(),
    back: jest.fn(),
    canGoBack: jest.fn(() => false),
  };
  return {
    useRouter: () => router,
    useLocalSearchParams: () => ({}),
    router,
  };
});
