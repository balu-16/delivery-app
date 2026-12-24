/// <reference types="jest" />
import { render } from '@testing-library/react-native';
import { CartLineItem } from '../app/(tabs)/cart';
import { getRegisteredTarget } from '../store/agentUiStore';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn(), setParams: jest.fn() },
  useFocusEffect: jest.fn(),
  usePathname: () => '/cart',
}));
jest.mock('../src/store/customer', () => {
  const useCustomer = (selector?: (state: Record<string, unknown>) => unknown) => selector ? selector({}) : {};
  useCustomer.getState = () => ({});
  return { useCustomer };
});
jest.mock('../src/notifications/push', () => ({
  enablePushNotifications: jest.fn(),
  pushOptedOut: jest.fn(),
  usePushStatus: () => 'unknown',
}));
jest.mock('../src/auth/session', () => ({ accessToken: jest.fn().mockResolvedValue('customer-token') }));
jest.mock('../src/api/customer', () => ({ customerApi: { coupons: jest.fn() } }));
jest.mock('../components/connected/AddressPanel', () => ({ AddressPanel: () => null }));
jest.mock('../components/connected/useProductPhoto', () => ({
  useProductPhoto: () => ({ source: null, placeholder: undefined, illustrative: false, onError: jest.fn() }),
}));
jest.mock('expo-image', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { Image: (props: { accessibilityLabel?: string }) => React.createElement(View, { accessibilityLabel: props.accessibilityLabel ?? 'product image' }) };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../hooks/useRefresh', () => ({ useRefresh: (fn: () => Promise<void>) => ({ refreshing: false, onRefresh: fn }) }));
jest.mock('../components/ui/Button', () => {
  const React = require('react'); const { Pressable, Text } = require('react-native');
  return { Button: ({ label, onPress, disabled, loading }: { label: string; onPress?: () => void; disabled?: boolean; loading?: boolean }) => React.createElement(Pressable, { onPress, disabled: disabled || loading, accessibilityRole: 'button' }, React.createElement(Text, null, label)) };
});
jest.mock('../components/ui/Screen', () => {
  const React = require('react'); const { View } = require('react-native');
  return { Screen: ({ children }: { children: React.ReactNode }) => React.createElement(View, null, children) };
});
jest.mock('../utils/haptics', () => ({ selectionFeedback: jest.fn() }));

test('cart line + stepper meta labels carry live quantity and unit price', async () => {
  const updateCart = jest.fn().mockResolvedValue(undefined);
  const undoCart = jest.fn().mockResolvedValue(undefined);
  const { unmount } = await render(
    <CartLineItem
      variantId="variant-1"
      name="A2 Milk"
      variantName="500 ml"
      image={null}
      quantity="2"
      unitPricePaise="5500"
      issueCode={null}
      freshPrice={null}
      available={0}
      locked={false}
      saving={false}
      undoable={false}
      updateCart={updateCart}
      undoCart={undoCart}
      agentActive
    />,
  );

  expect(getRegisteredTarget('cart:item:variant-1')?.target.meta?.label).toBe(
    'A2 Milk 500 ml in cart, quantity 2, ₹55.00 each',
  );
  expect(getRegisteredTarget('cart:item:variant-1.minus')?.target.meta?.label).toBe('Remove one A2 Milk (quantity 2)');
  expect(getRegisteredTarget('cart:item:variant-1.plus')?.target.meta?.label).toBe('Add one A2 Milk (quantity 2)');

  await getRegisteredTarget('cart:item:variant-1.plus')!.target.activate!();
  expect(updateCart).toHaveBeenCalledWith('variant-1', 1);
  await unmount();
});
