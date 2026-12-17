/// <reference types="jest" />
import { fireEvent, render, screen } from '@testing-library/react-native';
import { BackButton } from '../components/connected/BackButton';

const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockCanGoBack = jest.fn(() => true);
jest.mock('expo-router', () => ({
  router: {
    back: () => mockBack(),
    replace: (href: unknown) => mockReplace(href),
    canGoBack: () => mockCanGoBack(),
  },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockCanGoBack.mockReturnValue(true);
});

test('VX8-4 BackButton: pops the stack when there is somewhere to go back to', async () => {
  await render(<BackButton />);
  fireEvent.press(screen.getByLabelText('Back'));
  expect(mockBack).toHaveBeenCalledTimes(1);
  expect(mockReplace).not.toHaveBeenCalled();
});

test('VX8-4 BackButton: unified fallback replaces to /home on a deep link (no stack)', async () => {
  mockCanGoBack.mockReturnValue(false);
  await render(<BackButton />);
  fireEvent.press(screen.getByLabelText('Back'));
  expect(mockBack).not.toHaveBeenCalled();
  expect(mockReplace).toHaveBeenCalledWith('/home');
});

test('VX8-4 BackButton: explicit fallbackHref wins when the stack is empty', async () => {
  mockCanGoBack.mockReturnValue(false);
  await render(<BackButton fallbackHref="/profile" />);
  fireEvent.press(screen.getByLabelText('Back'));
  expect(mockReplace).toHaveBeenCalledWith('/profile');
});

test('VX8-4 BackButton: explicit onPress overrides the unified fallback', async () => {
  const onPress = jest.fn();
  await render(<BackButton onPress={onPress} />);
  fireEvent.press(screen.getByLabelText('Back'));
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(mockBack).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
});
