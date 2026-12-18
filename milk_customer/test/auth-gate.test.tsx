/// <reference types="jest" />
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { AuthGate } from '../components/connected/AuthGate';
import { AuthError } from '../src/auth/cognito';
import { completePasswordChange, confirmSignUp, login, signUp } from '../src/auth/session';

const mockInitialize = jest.fn().mockResolvedValue(undefined);
const mockLoad = jest.fn().mockResolvedValue(undefined);
const mockCheckPendingPlacement = jest.fn().mockResolvedValue(undefined);
const mockCustomer = { status:'signedOut' as string, initialize:mockInitialize, load:mockLoad, logout:jest.fn(), error:null as string | null, checkPendingPlacement:mockCheckPendingPlacement };
jest.mock('../src/store/customer', () => ({ useCustomer: (selector: (state: typeof mockCustomer) => unknown) => selector(mockCustomer) }));
jest.mock('../src/permissions/onboarding', () => ({ runPermissionsOnboarding: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../components/connected/VoiceOverlay', () => ({ VoiceOverlay: () => null }));
jest.mock('../components/connected/AgentActionOverlay', () => ({ AgentActionOverlay: () => null }));
jest.mock('../src/auth/session', () => ({
  cancelPasswordChange:jest.fn(), completePasswordChange:jest.fn(), confirmPasswordReset:jest.fn(),
  confirmSignUp:jest.fn(), login:jest.fn(), requestPasswordReset:jest.fn(), resendSignUpCode:jest.fn(), signUp:jest.fn(),
  PasswordChangedError: class PasswordChangedError extends Error { original: unknown; constructor(original:unknown) { super(); this.original=original; } },
  PasswordChangeUncertainError: class PasswordChangeUncertainError extends Error {},
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top:0, bottom:0 }) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('../components/ui/Button', () => {
  const React = require('react'); const { Pressable, Text } = require('react-native');
  return { Button: ({label,onPress,disabled}: {label:string;onPress:()=>void;disabled?:boolean}) => React.createElement(Pressable, {onPress,disabled,accessibilityRole:'button',accessibilityLabel:label}, React.createElement(Text, null, label)) };
});
jest.mock('../components/ui/Screen', () => {
  const React = require('react'); const { View } = require('react-native');
  return { Screen: ({children}: {children:React.ReactNode}) => React.createElement(View,null,children) };
});

beforeEach(() => { jest.clearAllMocks(); mockCustomer.status = 'signedOut'; mockCustomer.error = null; });

test('shows an actionable credential error on the sign-in screen', async () => {
  jest.mocked(login).mockRejectedValue(new AuthError('INVALID_CREDENTIALS'));
  await render(<AuthGate><></></AuthGate>);
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'person@example.com');
  await fireEvent.changeText(screen.getByLabelText('Password'), 'incorrect');
  await fireEvent.press(screen.getByText('Sign in'));
  expect(screen.getByText(/email or password is incorrect/i)).toBeTruthy();
});

test('keeps email verification completed when the subsequent server bootstrap fails', async () => {
  jest.mocked(signUp).mockResolvedValue({confirmed:false});
  jest.mocked(confirmSignUp).mockResolvedValue();
  jest.mocked(login).mockRejectedValue(new AuthError('BACKEND_UNREACHABLE'));
  await render(<AuthGate><></></AuthGate>);
  await fireEvent.press(screen.getByText('Create account'));
  await fireEvent.changeText(screen.getByLabelText('Your name'), 'Person');
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'person@example.com');
  await fireEvent.changeText(screen.getByLabelText('Password'), 'Temporary-123!');
  await fireEvent.press(screen.getByLabelText('Create account'));
  await fireEvent.changeText(screen.getByLabelText('Verification code'), '123456');
  await fireEvent.press(screen.getByText('Verify email'));
  expect(confirmSignUp).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/Email verified.*Cannot reach the customer server/i)).toBeTruthy();
  expect(screen.getByText('Sign in')).toBeTruthy();
});

test('offers a new-password form after accepting a temporary password', async () => {
  jest.mocked(login).mockResolvedValue({kind:'newPasswordRequired', requiredAttributes:['name']});
  jest.mocked(completePasswordChange).mockResolvedValue();
  await render(<AuthGate><></></AuthGate>);
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'person@example.com');
  await fireEvent.changeText(screen.getByLabelText('Password'), 'temporary');
  await fireEvent.press(screen.getByText('Sign in'));
  await fireEvent.changeText(screen.getByLabelText('Your name'), 'Person');
  await fireEvent.changeText(screen.getByLabelText('New password'), 'New-password-123!');
  await fireEvent.press(screen.getByText('Update password'));
  expect(completePasswordChange).toHaveBeenCalledWith('New-password-123!', expect.objectContaining({name:'Person'}));
  expect(mockLoad).toHaveBeenCalled();
});

test('shows the specific missing login fields rather than one generic error', async () => {
  await render(<AuthGate><></></AuthGate>);
  await fireEvent.press(screen.getByText('Sign in'));
  expect(screen.getByText('Enter your email address.')).toBeTruthy();
  expect(screen.getByText('Enter your password.')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'person@example.com');
  expect(screen.queryByText('Enter your email address.')).toBeNull();
  expect(screen.getByText('Enter your password.')).toBeTruthy();
});

test('adds the Indian country code to a required phone attribute', async () => {
  jest.mocked(login).mockResolvedValue({ kind:'newPasswordRequired', requiredAttributes:['phone_number'] });
  jest.mocked(completePasswordChange).mockResolvedValue();
  await render(<AuthGate><></></AuthGate>);
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'person@example.com');
  await fireEvent.changeText(screen.getByLabelText('Password'), 'temporary');
  await fireEvent.press(screen.getByText('Sign in'));
  await fireEvent.changeText(screen.getByLabelText('Phone number'), '9876543210');
  await fireEvent.changeText(screen.getByLabelText('New password'), 'New-password-123!');
  await fireEvent.press(screen.getByText('Update password'));
  expect(completePasswordChange).toHaveBeenCalledWith('New-password-123!', expect.objectContaining({ phone_number: '+919876543210' }));
});

test('expands the referral field and resets a password with a code', async () => {
  const { requestPasswordReset, confirmPasswordReset } = require('../src/auth/session') as typeof import('../src/auth/session');
  jest.mocked(requestPasswordReset).mockResolvedValue();
  jest.mocked(confirmPasswordReset).mockResolvedValue();
  jest.mocked(login).mockRejectedValue(new AuthError('EXPIRED_CODE'));
  await render(<AuthGate><></></AuthGate>);
  await fireEvent.press(screen.getByLabelText('Add referral code'));
  await fireEvent.changeText(screen.getByLabelText('Referral code'), 'ABCDEF0123456789');
  await fireEvent.press(screen.getByText('Forgot password?'));
  await fireEvent.changeText(screen.getByLabelText('Email address'), 'person@example.com');
  await fireEvent.press(screen.getByText('Send reset code'));
  expect(requestPasswordReset).toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Password reset code'), '654321');
  await fireEvent.changeText(screen.getByLabelText('New password'), 'New-password-123!');
  await fireEvent.press(screen.getByText('Update password'));
  expect(confirmPasswordReset).toHaveBeenCalled();
  expect(screen.getByText('Customer Login')).toBeTruthy();
});

test('VX1: restoring shows home skeleton, never login; then children when signed in', async () => {
  mockCustomer.status = 'loading';
  const view = await render(<AuthGate><Text>HOME SENTINEL</Text></AuthGate>);
  expect(screen.getByLabelText('Loading home')).toBeTruthy();
  expect(screen.queryByText('Customer Login')).toBeNull();
  expect(screen.queryByLabelText('Email address')).toBeNull();
  expect(screen.queryByText('HOME SENTINEL')).toBeNull();
  mockCustomer.status = 'signedIn';
  await view.rerender(<AuthGate><Text>HOME SENTINEL</Text></AuthGate>);
  expect(screen.getByText('HOME SENTINEL')).toBeTruthy();
  expect(screen.queryByLabelText('Loading home')).toBeNull();
});

test('VX1: signedOut goes straight to login, no skeleton', async () => {
  await render(<AuthGate><></></AuthGate>);
  expect(screen.getByText('Customer Login')).toBeTruthy();
  expect(screen.getByLabelText('Email address')).toBeTruthy();
  expect(screen.queryByLabelText('Loading home')).toBeNull();
});

test('VX1: unavailable shows retry card without login chrome', async () => {
  mockCustomer.status = 'unavailable';
  mockCustomer.error = 'test unavailable error';
  await render(<AuthGate><></></AuthGate>);
  expect(screen.getByText('test unavailable error')).toBeTruthy();
  expect(screen.getByText('Try again')).toBeTruthy();
  expect(screen.queryByText('Customer Login')).toBeNull();
  expect(screen.queryByLabelText('Email address')).toBeNull();
});
