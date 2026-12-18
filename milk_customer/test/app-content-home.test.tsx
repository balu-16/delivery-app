/// <reference types="jest" />
import { act, render, screen } from '@testing-library/react-native';
import { Catalog } from '../components/connected/Catalog';
import { customerApi, type AppContentItem } from '../src/api/customer';

// Mirrors the catalog-preview harness; adds the app-content audience read.
const mockState = {
  profile:{name:'Customer'}, addresses:[], selectedAddress:null, products:[], cursor:null,
  loadCatalog:jest.fn(), pendingPlacement:null, cart:null, notifications:[], loadAccount:jest.fn(),
  readNotifications:jest.fn(), favorites:[], favoritesLoaded:true, favoriteBusy:[],
  toggleFavorite:jest.fn(), updateCart:jest.fn(), error:null, clearError:jest.fn(),
};
jest.mock('../src/store/customer', () => {
  const useCustomer = (selector?: (state: typeof mockState) => unknown) => selector ? selector(mockState) : mockState;
  useCustomer.getState = () => mockState;
  return { useCustomer };
});
jest.mock('../src/auth/session', () => ({ accessToken: jest.fn().mockResolvedValue('customer-token') }));
jest.mock('../src/api/customer', () => ({ customerApi: { catalogPreview: jest.fn(), appContent: jest.fn() } }));
jest.mock('../components/animations/FlyToCart', () => ({ useFlyToCart: () => ({ fly: jest.fn() }) }));
jest.mock('../components/animations/PressableScale', () => {
  const React = require('react'); const { Pressable } = require('react-native');
  return { PressableScale: React.forwardRef((props: object, ref: unknown) => React.createElement(Pressable, {...props,ref})) };
});
jest.mock('../components/connected/AddressPanel', () => {
  const React = require('react'); const { Text } = require('react-native');
  return { AddressPanel: () => React.createElement(Text,null,'Address form') };
});
jest.mock('../components/ui/BottomSheet', () => {
  const React = require('react'); const { View } = require('react-native');
  return { BottomSheet: ({children}: {children:React.ReactNode}) => React.createElement(View,null,children) };
});
jest.mock('../components/ui/Button', () => {
  const React = require('react'); const { Pressable, Text } = require('react-native');
  return { Button: ({label,onPress,disabled}: {label:string;onPress:()=>void;disabled?:boolean}) => React.createElement(Pressable,{onPress,disabled,accessibilityRole:'button'},React.createElement(Text,null,label)) };
});
jest.mock('../components/ui/Screen', () => {
  const React = require('react'); const { View } = require('react-native');
  return { Screen: ({children}: {children:React.ReactNode}) => React.createElement(View,null,children) };
});
jest.mock('../components/connected/PushNotifications', () => ({PushSettings: () => null}));
jest.mock('../components/connected/useProductPhoto', () => ({useProductPhoto: () => ({source:null,illustrative:false,onError:jest.fn()})}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-linear-gradient', () => { const React = require('react'); const {View} = require('react-native'); return {LinearGradient: ({children}: {children:React.ReactNode}) => React.createElement(View,null,children)}; });
jest.mock('expo-router', () => ({ router: {push:jest.fn()}, usePathname: () => '/home' }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top:0, bottom:0 }) }));

function item(slot: AppContentItem['slot'], state: AppContentItem['state'], title: string): AppContentItem {
  return {
    slot, state, locale: state === 'UNSET' ? null : 'en',
    title: state === 'VISIBLE' ? title : null,
    body: state === 'VISIBLE' ? `${title} body` : null,
    imageMediaId: null, imageUrl: null,
    destination: state === 'VISIBLE' ? '/cart' : null,
    version: state === 'UNSET' ? null : 1,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({items:[]});
});

test('published banner and offers content replaces the bundled defaults', async () => {
  jest.mocked(customerApi.appContent).mockResolvedValue([
    item('CUSTOMER_HOME_BANNER', 'VISIBLE', 'Monsoon offer'),
    item('CUSTOMER_OFFERS_CARD', 'VISIBLE', 'Server offers'),
    item('CUSTOMER_HELP', 'UNSET', ''),
  ]);
  await render(<Catalog home />);
  expect(await screen.findByText('Monsoon offer')).toBeTruthy();
  expect(screen.getByText('Server offers')).toBeTruthy();
  expect(screen.queryByText('Freshness at your door')).toBeNull();
  expect(screen.queryByText('Check available savings at checkout')).toBeNull();
});

test('disabled slots are hidden instead of falling back to bundled copy', async () => {
  jest.mocked(customerApi.appContent).mockResolvedValue([
    item('CUSTOMER_HOME_BANNER', 'DISABLED', 'Hidden banner'),
    item('CUSTOMER_OFFERS_CARD', 'INACTIVE', 'Hidden offers'),
    item('CUSTOMER_HELP', 'UNSET', ''),
  ]);
  await render(<Catalog home />);
  // Flush the content fetch (initial render shows bundled copy while loading).
  await act(async () => {});
  expect(screen.queryByText('Freshness at your door')).toBeNull();
  expect(screen.queryByText('Offers for your cart')).toBeNull();
  expect(screen.queryByText('Hidden banner')).toBeNull();
  expect(screen.queryByText('Hidden offers')).toBeNull();
});

test('a failed content fetch falls back to the bundled defaults', async () => {
  jest.mocked(customerApi.appContent).mockRejectedValue(new Error('Network down'));
  await render(<Catalog home />);
  await act(async () => {});
  expect(await screen.findByText('Freshness at your door')).toBeTruthy();
  expect(screen.getByText('Offers for your cart')).toBeTruthy();
});

test('unset slots fall back to the bundled defaults', async () => {
  jest.mocked(customerApi.appContent).mockResolvedValue([
    item('CUSTOMER_HOME_BANNER', 'UNSET', ''),
    item('CUSTOMER_OFFERS_CARD', 'UNSET', ''),
    item('CUSTOMER_HELP', 'UNSET', ''),
  ]);
  await render(<Catalog home />);
  await act(async () => {});
  expect(await screen.findByText('Freshness at your door')).toBeTruthy();
  expect(screen.getByText('Offers for your cart')).toBeTruthy();
});
