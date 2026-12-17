/// <reference types="jest" />
import { fireEvent, render, screen } from '@testing-library/react-native';
import ProductDetailPage from '../app/product/[id]';
import { customerApi } from '../src/api/customer';

const mockUpdateCart = jest.fn();
const mockParams: { id?: string; variantId?: string } = {};
const mockState = {
  selectedAddress: null as string | null,
  favorites: [] as string[],
  favoritesLoaded: true,
  toggleFavorite: jest.fn(),
  updateCart: mockUpdateCart,
  pendingPlacement: null,
  products: [] as unknown[],
};
jest.mock('../src/store/customer', () => {
  const useCustomer = (selector?: (state: typeof mockState) => unknown) => selector ? selector(mockState) : mockState;
  useCustomer.getState = () => mockState;
  return { useCustomer };
});
jest.mock('../src/auth/session', () => ({ accessToken: jest.fn().mockResolvedValue('customer-token') }));
jest.mock('../src/api/customer', () => ({ customerApi: { catalogPreview: jest.fn(), product: jest.fn() } }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn(), setParams: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('../components/connected/useProductPhoto', () => ({ useProductPhoto: () => ({ source: null, illustrative: false, onError: jest.fn() }) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../components/ui/Button', () => {
  const React = require('react'); const { Pressable, Text } = require('react-native');
  return { Button: ({ label, onPress, disabled }: { label: string; onPress?: () => void; disabled?: boolean }) => React.createElement(Pressable, { onPress, disabled, accessibilityRole: 'button' }, React.createElement(Text, null, label)) };
});
jest.mock('../components/ui/Screen', () => {
  const React = require('react'); const { View } = require('react-native');
  return { Screen: ({ children }: { children: React.ReactNode }) => React.createElement(View, null, children) };
});
jest.mock('../components/connected/PageHeader', () => {
  const React = require('react'); const { Text, View } = require('react-native');
  return { PageHeader: ({ title, sub }: { title?: string; sub?: string }) => React.createElement(View, null, React.createElement(Text, null, title), sub ? React.createElement(Text, null, sub) : null) };
});
jest.mock('../hooks/useRefresh', () => ({ useRefresh: (fn: () => Promise<void>) => ({ refreshing: false, onRefresh: fn }) }));

const PID = (n: number) => `01800000-0000-7000-8003-${String(n).padStart(12, '0')}`;
const VID = (n: number) => `01800000-0000-7000-8004-${String(n).padStart(12, '0')}`;
const seedItem = (g: number, price: string) => ({
  productId: PID(g), name: `Apple ${g} g`, description: 'Crisp', categoryId: 'produce', categoryName: 'Produce',
  variantId: VID(g), variantName: 'Standard pack', sellingPaise: price, mrpPaise: price, discountPercent: 0, images: [],
  availability: 'IN_STOCK',
});

beforeEach(() => {
  jest.clearAllMocks();
  mockState.selectedAddress = null;
  mockState.favorites = [];
  mockState.products = [];
  mockParams.id = PID(100);
  mockParams.variantId = VID(100);
});

test('REWORK-2D: no-address detail shows base name + Quantity chips + Add', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000'), seedItem(400, '7000'), seedItem(1000, '9000')],
  } as never);
  await render(<ProductDetailPage />);
  expect((await screen.findAllByText('Apple')).length).toBeGreaterThan(0);
  expect(screen.queryByText('Apple 100 g')).toBeNull();
  expect(screen.getByText('Quantity')).toBeTruthy();
  expect(screen.getAllByText(/100 g/).length).toBeGreaterThan(0);
  expect(screen.getByText(/1000 g/)).toBeTruthy();
  await fireEvent.press(screen.getByText(/1000 g/));
  await fireEvent.press(screen.getByText('Add to cart'));
  expect(mockUpdateCart).toHaveBeenCalledWith(VID(1000), 1, expect.objectContaining({ sellingPaise: '9000' }));
});

test('REWORK-2D: addressed detail merges preview siblings missing from store page', async () => {
  mockState.selectedAddress = '01800000-0000-7000-8001-000000000001';
  mockState.products = [seedItem(100, '3000')];
  jest.mocked(customerApi.product).mockResolvedValue({ items: [seedItem(100, '3000')], nextCursor: null } as never);
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000'), seedItem(200, '5000'), seedItem(1000, '9000')],
  } as never);
  await render(<ProductDetailPage />);
  expect((await screen.findAllByText('Apple')).length).toBeGreaterThan(0);
  expect(screen.getByText('Quantity')).toBeTruthy();
  expect(screen.getByText(/1000 g/)).toBeTruthy();
  await fireEvent.press(screen.getByText(/1000 g/));
  // REWORK-3A: preview-only sibling must NOT claim in-stock at address.
  expect(await screen.findByText('Availability is checked at your address.')).toBeTruthy();
  expect(screen.queryByText('In stock at this address.')).toBeNull();
  await fireEvent.press(screen.getByText('Add to cart'));
  expect(mockUpdateCart).toHaveBeenCalledWith(VID(1000), 1, expect.objectContaining({ sellingPaise: '9000' }));
});

test('Audit-3 Area2: heart stays on across seed siblings; tap clears favorited sibling', async () => {
  // Seed shape: 100 g favorited (PID(100)); landing on 1000 g (PID(1000))
  // must still show selected heart, and pressing it must toggle PID(100).
  mockState.favorites = [PID(100)];
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000'), seedItem(1000, '9000')],
  } as never);
  mockParams.id = PID(1000);
  mockParams.variantId = VID(1000);
  await render(<ProductDetailPage />);
  const heart = await screen.findByLabelText(/Remove .* from favorites/);
  expect(heart.props.accessibilityState?.selected).toBe(true);
  await fireEvent.press(heart);
  expect(mockState.toggleFavorite).toHaveBeenCalledWith(PID(100));
});
