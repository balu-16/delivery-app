/// <reference types="jest" />
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import ProductDetailPage from '../app/product/[id]';
import { customerApi } from '../src/api/customer';
import { getRegisteredTarget } from '../store/agentUiStore';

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
  cart: null as { lines: { variantId: string; quantity: number; unitPricePaise: string }[] } | null,
};
jest.mock('../src/store/customer', () => {
  const useCustomer = (selector?: (state: typeof mockState) => unknown) => selector ? selector(mockState) : mockState;
  useCustomer.getState = () => mockState;
  return { useCustomer };
});
jest.mock('../src/auth/session', () => ({ accessToken: jest.fn().mockResolvedValue('customer-token') }));
jest.mock('../src/api/customer', () => ({
  customerApi: {
    catalogPreview: jest.fn(),
    product: jest.fn(),
    category: jest.fn(),
    ratingAggregate: jest.fn().mockResolvedValue({ aggregate: null }),
    productReviews: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
    submitProductRating: jest.fn().mockResolvedValue({ id: 'rating-1' }),
  },
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn(), setParams: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('../components/connected/useProductPhoto', () => ({
  useProductPhoto: (path: string | null) => path
    ? { source: { uri: path }, placeholder: undefined, illustrative: false, onError: jest.fn() }
    : { source: { uri: 'illustration' }, placeholder: undefined, illustrative: true, onError: jest.fn() },
}));
jest.mock('expo-image', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { Image: (props: { accessibilityLabel?: string }) => React.createElement(View, { accessibilityLabel: props.accessibilityLabel ?? 'product image' }) };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../components/animations/PressableScale', () => {
  const React = require('react');
  const { Pressable } = require('react-native');
  return { PressableScale: React.forwardRef((props: object, ref: unknown) => React.createElement(Pressable, { ...props, ref })) };
});
jest.mock('../components/animations/FlyToCart', () => ({ useFlyToCart: () => ({ fly: jest.fn() }) }));
jest.mock('../components/ui/BottomSheet', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { BottomSheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? React.createElement(View, null, children) : null) };
});
jest.mock('../components/ui/Button', () => {
  const React = require('react'); const { Pressable, Text } = require('react-native');
  return { Button: ({ label, onPress, disabled, loading }: { label: string; onPress?: () => void; disabled?: boolean; loading?: boolean }) => React.createElement(Pressable, { onPress, disabled: disabled || loading, accessibilityRole: 'button' }, React.createElement(Text, null, label)) };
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
const seedItem = (g: number, price: string, extra: Record<string, unknown> = {}) => ({
  productId: PID(g), name: `Apple ${g} g`, description: 'Crisp', categoryId: 'produce', categoryName: 'Produce',
  variantId: VID(g), variantName: 'Standard pack', sellingPaise: price, mrpPaise: price, discountPercent: 0, images: [],
  availability: 'IN_STOCK', maxPerOrder: 20,
  ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(customerApi.ratingAggregate).mockResolvedValue({ aggregate: null } as never);
  jest.mocked(customerApi.productReviews).mockResolvedValue({ items: [], nextCursor: null } as never);
  jest.mocked(customerApi.submitProductRating).mockResolvedValue({ id: 'rating-1' } as never);
  mockState.selectedAddress = null;
  mockState.favorites = [];
  mockState.products = [];
  mockState.cart = null;
  mockState.pendingPlacement = null;
  mockParams.id = PID(100);
  mockParams.variantId = VID(100);
});

test('REWORK-2D: no-address detail shows base name + Pack size dropdown + Add', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000'), seedItem(400, '7000'), seedItem(1000, '9000')],
  } as never);
  await render(<ProductDetailPage />);
  expect((await screen.findAllByText('Apple')).length).toBeGreaterThan(0);
  expect(screen.queryByText('Apple 100 g')).toBeNull();
  expect(screen.getByText('Pack size')).toBeTruthy();
  expect(screen.getAllByText(/100 g/).length).toBeGreaterThan(0);
  // Open the dropdown and pick the 1000 g variant: price changes to ₹90.00.
  await fireEvent.press(screen.getByLabelText(/Pack size 100 g/));
  expect(await screen.findByText('1000 g')).toBeTruthy();
  await fireEvent.press(screen.getByText('1000 g'));
  expect(await screen.findAllByText('₹90.00')).toBeTruthy();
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
  jest.mocked(customerApi.category).mockResolvedValue({ items: [], nextCursor: null } as never);
  await render(<ProductDetailPage />);
  expect((await screen.findAllByText('Apple')).length).toBeGreaterThan(0);
  expect(screen.getByText('Pack size')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText(/Pack size 100 g/));
  expect(await screen.findByText(/1000 g/)).toBeTruthy();
  await fireEvent.press(screen.getByText('1000 g'));
  // REWORK-3A: preview-only sibling must NOT claim in-stock at address.
  expect(await screen.findByText('Availability is checked at your address.')).toBeTruthy();
  expect(screen.queryByText('In stock at this address.')).toBeNull();
  await fireEvent.press(screen.getByText('Add to cart'));
  expect(mockUpdateCart).toHaveBeenCalledWith(VID(1000), 1, expect.objectContaining({ sellingPaise: '9000' }));
});

test('Audit-3 Area2: heart stays on across seed siblings; tap clears favorited sibling', async () => {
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

test('gallery renders remote images with dots; falls back to illustration when no images', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000', { images: ['/media/a.jpg', '/media/b.jpg'] })],
  } as never);
  await render(<ProductDetailPage />);
  expect(await screen.findByLabelText('Photo 2')).toBeTruthy();
  expect(screen.getAllByLabelText('Apple 100 g').length).toBeGreaterThan(0);
});

test('gallery fallback page shows Illustration when product has no images', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seedItem(100, '3000')] } as never);
  await render(<ProductDetailPage />);
  expect(await screen.findByText('Illustration')).toBeTruthy();
  expect(screen.queryByLabelText('Photo 2')).toBeNull();
});

test('stepper increments/decrements cart quantity and respects maxPerOrder', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000', { maxPerOrder: 2 })],
  } as never);
  mockState.cart = { lines: [{ variantId: VID(100), quantity: 1, unitPricePaise: '3000' }] };
  await render(<ProductDetailPage />);
  await screen.findByText('Apple');
  await fireEvent.press(screen.getByLabelText('Increase quantity'));
  expect(mockUpdateCart).toHaveBeenCalledWith(VID(100), 1, expect.objectContaining({ sellingPaise: '3000' }));
  await fireEvent.press(screen.getByLabelText('Decrease quantity'));
  expect(mockUpdateCart).toHaveBeenCalledWith(VID(100), -1, expect.objectContaining({ sellingPaise: '3000' }));
});

test('stepper respects maxPerOrder at the limit', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000', { maxPerOrder: 2 })],
  } as never);
  mockState.cart = { lines: [{ variantId: VID(100), quantity: 2, unitPricePaise: '3000' }] };
  await render(<ProductDetailPage />);
  await screen.findByText('Apple');
  await fireEvent.press(screen.getByLabelText('Increase quantity'));
  expect(mockUpdateCart).not.toHaveBeenCalled();
  expect(await screen.findByText('Maximum 2 per order')).toBeTruthy();
});

test('sticky bar adds at qty 0 and shows in-cart state above 0', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seedItem(100, '3000')] } as never);
  mockState.cart = { lines: [] };
  await render(<ProductDetailPage />);
  await fireEvent.press(await screen.findByText('Add to cart'));
  expect(mockUpdateCart).toHaveBeenCalledWith(VID(100), 1, expect.objectContaining({ sellingPaise: '3000' }));

  mockState.cart = { lines: [{ variantId: VID(100), quantity: 3, unitPricePaise: '3000' }] };
  mockUpdateCart.mockClear();
  await render(<ProductDetailPage />);
  expect(await screen.findByText('3 in cart')).toBeTruthy();
  expect(screen.queryByText('Add to cart')).toBeNull();
});

test('ratings summary comes from mocked aggregate; reviews list renders', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seedItem(100, '3000')] } as never);
  jest.mocked(customerApi.ratingAggregate).mockResolvedValue({ aggregate: { count: 3, average: 4.5 } } as never);
  jest.mocked(customerApi.productReviews).mockResolvedValue({
    items: [{ id: 'r1', stars: 5, comment: 'Great milk', createdAt: '2026-12-01T00:00:00.000Z', raterName: 'Priya Sharma', mine: false, targetId: VID(100) }],
    nextCursor: null,
  } as never);
  await render(<ProductDetailPage />);
  expect((await screen.findAllByText(/4\.5 \(3\)/)).length).toBeGreaterThan(0);
  expect(await screen.findByText('Great milk')).toBeTruthy();
  expect(screen.getByText(/Priya/)).toBeTruthy();
});

test('not-eligible copy shows when submit is rejected as not allowed', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seedItem(100, '3000')] } as never);
  const err = new Error('RATING_NOT_ALLOWED') as Error & { code: string };
  err.code = 'RATING_NOT_ALLOWED';
  jest.mocked(customerApi.submitProductRating).mockRejectedValue(err);
  await render(<ProductDetailPage />);
  await screen.findByText('Rate this product');
  await fireEvent.press(screen.getByLabelText('Rate 5 stars'));
  await fireEvent.press(screen.getByText('Submit review'));
  expect(await screen.findByText('You can rate this product after it has been delivered.')).toBeTruthy();
});

test('already-rated state shows yours and hides the write form', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seedItem(100, '3000')] } as never);
  jest.mocked(customerApi.productReviews).mockResolvedValue({
    items: [{ id: 'r9', stars: 4, comment: 'My take', createdAt: '2026-12-01T00:00:00.000Z', raterName: 'Customer', mine: true, targetId: VID(100) }],
    nextCursor: null,
  } as never);
  await render(<ProductDetailPage />);
  expect(await screen.findByText('Your rating')).toBeTruthy();
  expect(screen.getAllByText('My take').length).toBeGreaterThan(0);
  expect(screen.queryByText('Submit review')).toBeNull();
});

test('suppressed aggregate with populated reviews shows customer review count, never No ratings yet', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seedItem(100, '3000')] } as never);
  jest.mocked(customerApi.ratingAggregate).mockResolvedValue({ aggregate: null } as never);
  jest.mocked(customerApi.productReviews).mockResolvedValue({
    items: [{ id: 'r2', stars: 5, comment: 'Great milk', createdAt: '2026-12-01T00:00:00.000Z', raterName: 'Priya Sharma', mine: false, targetId: VID(100) }],
    nextCursor: null,
  } as never);
  await render(<ProductDetailPage />);
  expect((await screen.findAllByText(/1 customer review/)).length).toBeGreaterThan(0);
  expect(screen.queryByText('No ratings yet for this product.')).toBeNull();
  expect(screen.queryByText('No ratings yet')).toBeNull();
});

test('window-expired rejection shows its own copy, not the not-delivered copy', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seedItem(100, '3000')] } as never);
  const err = new Error('RATING_WINDOW_EXPIRED') as Error & { code: string };
  err.code = 'RATING_WINDOW_EXPIRED';
  jest.mocked(customerApi.submitProductRating).mockRejectedValue(err);
  await render(<ProductDetailPage />);
  await screen.findByText('Rate this product');
  await fireEvent.press(screen.getByLabelText('Rate 5 stars'));
  await fireEvent.press(screen.getByText('Submit review'));
  expect(await screen.findByText('This product can no longer be rated.')).toBeTruthy();
  expect(screen.queryByText('You can rate this product after it has been delivered.')).toBeNull();
});

test('already-rated rejection names it plainly even when own review is not on the loaded page', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seedItem(100, '3000')] } as never);
  jest.mocked(customerApi.productReviews).mockResolvedValue({
    items: [{ id: 'r3', stars: 5, comment: 'Great milk', createdAt: '2026-12-01T00:00:00.000Z', raterName: 'Priya Sharma', mine: false, targetId: VID(100) }],
    nextCursor: null,
  } as never);
  const err = new Error('RATING_EXISTS') as Error & { code: string };
  err.code = 'RATING_EXISTS';
  jest.mocked(customerApi.submitProductRating).mockRejectedValue(err);
  await render(<ProductDetailPage />);
  await screen.findByText('Rate this product');
  await fireEvent.press(screen.getByLabelText('Rate 5 stars'));
  await fireEvent.press(screen.getByText('Submit review'));
  expect(await screen.findByText('You have already rated this product.')).toBeTruthy();
});

test('similar rail shows same-category products excluding current family', async () => {
  const banana = { ...seedItem(200, '4500'), productId: PID(200), name: 'Banana 200 g', variantId: VID(200) };
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000'), seedItem(1000, '9000'), banana],
  } as never);
  await render(<ProductDetailPage />);
  expect(await screen.findByText('Similar products')).toBeTruthy();
  expect(await screen.findByText('Banana')).toBeTruthy();
});

test('LOW_STOCK availability line shows Only N left', async () => {
  mockState.selectedAddress = '01800000-0000-7000-8001-000000000001';
  jest.mocked(customerApi.product).mockResolvedValue({
    items: [seedItem(100, '3000', { availability: 'LOW_STOCK', remaining: '3' })],
    nextCursor: null,
  } as never);
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seedItem(100, '3000')] } as never);
  jest.mocked(customerApi.category).mockResolvedValue({ items: [], nextCursor: null } as never);
  await render(<ProductDetailPage />);
  expect(await screen.findByText('Only 3 left at this address.')).toBeTruthy();
});

test('agent registrations: variant-picker opens sheet, rate sets pending stars, review-submit is sensitive without activate', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000'), seedItem(1000, '9000')],
  } as never);
  await render(<ProductDetailPage />);
  await screen.findByText('Apple');

  const picker = getRegisteredTarget('product-detail.variant-picker');
  expect(picker?.target.activate).toBeTruthy();
  await picker!.target.activate!();
  expect(await screen.findByText('1000 g')).toBeTruthy();
  expect(getRegisteredTarget(`product-detail.variant:${VID(1000)}`)?.target.activate).toBeTruthy();

  const rate = getRegisteredTarget('product-detail.rate:5');
  expect(rate?.target.activate).toBeTruthy();
  await rate!.target.activate!();
  await waitFor(() => expect(screen.getByText('Submit review')).toBeTruthy());

  const submit = getRegisteredTarget('product-detail.review-submit');
  expect(submit?.target.meta?.kind).toBe('sensitive');
  expect(submit?.target.activate).toBeUndefined();
  expect(getRegisteredTarget('product-detail.review-comment')?.target.setText).toBeTruthy();
  expect(getRegisteredTarget('product-detail.qty-plus')?.target.activate).toBeTruthy();
  expect(getRegisteredTarget('product-detail.add')?.target.activate).toBeTruthy();
});

test('audit: info targets carry price/rating/description labels; variant + view-cart registered', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({
    items: [seedItem(100, '3000', { mrpPaise: '4000', discountPercent: 25, description: 'Crisp apples' }), seedItem(1000, '9000')],
  } as never);
  jest.mocked(customerApi.ratingAggregate).mockResolvedValue({ aggregate: { count: 3, average: 4.5 } } as never);
  mockState.cart = { lines: [{ variantId: VID(100), quantity: 2, unitPricePaise: '3000' }] };
  await render(<ProductDetailPage />);
  await screen.findAllByText(/4\.5 \(3\)/);
  expect(await screen.findByText('2 in cart')).toBeTruthy();

  const price = getRegisteredTarget('product-detail.price');
  expect(price?.target.meta?.kind).toBe('text');
  expect(price?.target.activate).toBeUndefined();
  expect(price?.target.meta?.label).toContain('Price ₹30.00');
  expect(price?.target.meta?.label).toContain('MRP ₹40.00');
  expect(price?.target.meta?.label).toContain('25% off');
  expect((price?.target.meta?.label ?? '').length).toBeLessThanOrEqual(160);

  const ratingSummary = getRegisteredTarget('product-detail.rating-summary');
  expect(ratingSummary?.target.meta?.kind).toBe('text');
  expect(ratingSummary?.target.activate).toBeUndefined();
  await waitFor(() => expect(getRegisteredTarget('product-detail.rating-summary')?.target.meta?.label).toContain('Rated 4.5 out of 5 from 3 ratings'));

  const description = getRegisteredTarget('product-detail.description');
  expect(description?.target.meta?.kind).toBe('text');
  expect(description?.target.meta?.label).toContain('Crisp apples');

  const picker = getRegisteredTarget('product-detail.variant-picker');
  expect(picker?.target.meta?.label).toContain('selected 100 g ₹30.00');
  await picker!.target.activate!();
  expect(await screen.findByText('1000 g')).toBeTruthy();
  const variant = getRegisteredTarget(`product-detail.variant:${VID(100)}`);
  expect(variant?.target.meta?.label).toContain('₹30.00');
  expect(variant?.target.meta?.label).toContain(', selected');

  const viewCart = getRegisteredTarget('product-detail.view-cart');
  expect(viewCart?.target.meta?.label).toContain('View cart');
  expect(viewCart?.target.activate).toBeTruthy();
});
