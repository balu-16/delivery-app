/// <reference types="jest" />
import { act, render, screen } from '@testing-library/react-native';
import SupportListRoute from '../app/support/index';
import { riderApi, type AppContentItem } from '../src/api';

// The real /support route (also the pending-rider onboarding help entry)
// must render RIDER_HELP app content (customize2 §3E).
jest.mock('../src/api', () => ({
  ApiError: class ApiError extends Error {}, UploadError: class UploadError extends Error {},
  apiBase: () => 'http://api.invalid',
  riderApi: { tickets: jest.fn(), appContent: jest.fn(), createTicket: jest.fn() },
}));
jest.mock('../src/actions', () => ({ performAction: jest.fn() }));
jest.mock('../src/components/Brand', () => ({ Brand: () => null }));
jest.mock('../src/components/Skeleton', () => ({ CardListSkeleton: () => null }));
jest.mock('../src/components/Ui', () => {
  const React = require('react'), native = require('react-native');
  return {
    Text: native.Text,
    Card: ({ children }: { children: React.ReactNode }) => React.createElement(native.View, null, children),
    Button: ({ label, onPress, disabled }: { label: string; onPress?: () => void; disabled?: boolean }) =>
      React.createElement(native.Pressable, { onPress, disabled, accessibilityRole: 'button' }, React.createElement(native.Text, null, label)),
    PageTitle: ({ title, subtitle }: { title: string; subtitle?: string }) =>
      React.createElement(native.Text, null, subtitle ? `${title} — ${subtitle}` : title),
    IconBox: () => null,
  };
});
jest.mock('../src/partner-session', () => ({
  ensurePartnerIdentity: jest.fn().mockResolvedValue({ subject: 'rider', name: 'Rider', email: 'rider@example.invalid' }),
}));
jest.mock('../src/store', () => ({ useDemo: (selector: (value: unknown) => unknown) => selector({ language: 'en', setLanguage: jest.fn() }) }));
jest.mock('../src/screens/liveHelpers', () => ({ shortTime: () => '' }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useLocalSearchParams: () => ({}),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));

function help(state: AppContentItem['state'], title: string): AppContentItem[] {
  return [{
    slot: 'RIDER_HELP', state, locale: state === 'UNSET' ? null : 'en',
    title: state === 'VISIBLE' ? title : null,
    body: state === 'VISIBLE' ? `${title} body` : null,
    imageMediaId: null, imageUrl: null,
    destination: null, version: state === 'UNSET' ? null : 1,
  }];
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(riderApi.tickets).mockResolvedValue({ items: [], nextCursor: null } as never);
});

test('published RIDER_HELP copy replaces the bundled subtitle-only header', async () => {
  jest.mocked(riderApi.appContent).mockResolvedValue(help('VISIBLE', 'Rider help desk'));
  await render(<SupportListRoute />);
  expect(await screen.findByText('Rider help desk')).toBeTruthy();
  expect(screen.getByText('Rider help desk body')).toBeTruthy();
  // Bundled composer remains available underneath the server copy.
  expect(screen.getByText('Start a conversation')).toBeTruthy();
});

test('a disabled RIDER_HELP slot is hidden, bundled copy stays', async () => {
  jest.mocked(riderApi.appContent).mockResolvedValue(help('DISABLED', 'Hidden help'));
  await render(<SupportListRoute />);
  await act(async () => {});
  expect(jest.mocked(riderApi.appContent)).toHaveBeenCalled();
  expect(screen.queryByText('Hidden help')).toBeNull();
  expect(screen.getByText('Start a conversation')).toBeTruthy();
});

test('a failed help fetch falls back to the bundled copy', async () => {
  jest.mocked(riderApi.appContent).mockRejectedValue(new Error('Network down'));
  await render(<SupportListRoute />);
  await act(async () => {});
  expect(screen.queryByText('Help & support — Send a message to the support team.')).toBeTruthy();
  expect(screen.getByText('Start a conversation')).toBeTruthy();
});
