/// <reference types="jest" />
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Catalog } from '../components/connected/Catalog';
import { customerApi } from '../src/api/customer';

const mockFly = jest.fn();
const mockUpdateCart = jest.fn();
const mockState = {
  profile:{name:'Customer'}, addresses:[] as {id:string; line1?:string}[], selectedAddress:null as string | null, products:[] as unknown[], cursor:null as string | null,
  loadCatalog:jest.fn(), pendingPlacement:null, cart:null, notifications:[], loadAccount:jest.fn(),
  readNotifications:jest.fn(), favorites:[], favoritesLoaded:true, favoriteBusy:[],
  toggleFavorite:jest.fn(), updateCart:mockUpdateCart, error:null, clearError:jest.fn(),
};
jest.mock('../src/store/customer', () => {
  const useCustomer = (selector?: (state: typeof mockState) => unknown) => selector ? selector(mockState) : mockState;
  useCustomer.getState = () => mockState;
  return { useCustomer };
});
jest.mock('../src/auth/session', () => ({ accessToken: jest.fn().mockResolvedValue('customer-token') }));
jest.mock('../src/api/customer', () => ({ customerApi: { catalogPreview:jest.fn() } }));
jest.mock('../components/animations/FlyToCart', () => ({ useFlyToCart: () => ({ fly:mockFly }) }));
jest.mock('../components/animations/PressableScale', () => {
  const React = require('react'); const { Pressable } = require('react-native');
  return { PressableScale: React.forwardRef((props: object, ref: unknown) => React.createElement(Pressable, {...props,ref})) };
});
jest.mock('../components/connected/AddressPanel', () => {
  const React = require('react'); const { Text } = require('react-native');
  return { AddressPanel: ({visible}: {visible:boolean}) => visible ? React.createElement(Text,null,'Address form opened') : null };
});
jest.mock('../components/ui/BottomSheet', () => {
  const React = require('react'); const { Pressable, View } = require('react-native');
  return { BottomSheet: ({visible, children, refreshControl}: {visible:boolean;children:React.ReactNode;refreshControl?:React.ReactElement<{onRefresh:()=>void}>}) => visible ? React.createElement(View,null,
    refreshControl && React.createElement(Pressable,{accessibilityLabel:'Pull to refresh details',onPress:refreshControl.props.onRefresh}), children) : null };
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
jest.mock('expo-router', () => ({ router: {push:jest.fn()}, usePathname: () => '/products' }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top:0, bottom:0 }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockState.selectedAddress = null;
  mockState.addresses = [];
  mockState.products = [];
  mockState.cursor = null;
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({items:[
    {productId:'product-1',name:'Milk',description:'Fresh',categoryId:'category-1',categoryName:'Dairy',variantId:'variant-1',variantName:'500 ml',sellingPaise:'3500',mrpPaise:'4000',discountPercent:12,images:['/media/image']},
    {productId:'product-2',name:'Curd',description:'Fresh',categoryId:'category-1',categoryName:'Dairy',variantId:'variant-2',variantName:'400 g',sellingPaise:'4500',mrpPaise:'4500',discountPercent:0,images:['/media/image-2']},
  ]});
});

test('shows actual prices and adds to the cart without asking for an address', async () => {
  await render(<Catalog />);
  expect(await screen.findByText('Milk')).toBeTruthy();
  expect(screen.getByText('₹35.00')).toBeTruthy();
  expect(screen.getByText('₹40.00')).toBeTruthy();
  expect(screen.getByText('12% off')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Add Milk to cart'));
  expect(screen.queryByText('Address form opened')).toBeNull();
  expect(mockUpdateCart).toHaveBeenCalledWith('variant-1',1,expect.objectContaining({sellingPaise:'3500'}));
  expect(mockFly).toHaveBeenCalled();
});

test('searches the preview without requiring an address', async () => {
  await render(<Catalog />);
  await screen.findByText('Milk');
  await fireEvent.changeText(screen.getByLabelText('Search products'), 'curd');
  await fireEvent.press(screen.getByText('Search'));
  expect(screen.getByText('Curd')).toBeTruthy();
  expect(screen.queryByText('Milk')).toBeNull();
});

test('refreshing an open product uses its new price and description', async () => {
  await render(<Catalog />);
  await fireEvent.press(await screen.findByLabelText('View Milk'));
  const preview = await jest.mocked(customerApi.catalogPreview).mock.results[0]!.value;
  jest.mocked(customerApi.catalogPreview).mockResolvedValueOnce({ items: [
    { ...preview.items[0]!, description: 'Fresh batch detail', sellingPaise: '3700' },
  ] });
  await fireEvent.press(screen.getByLabelText('Pull to refresh details'));
  expect(await screen.findByText('Fresh batch detail')).toBeTruthy();
  await fireEvent.press(screen.getByText('Add to cart'));
  expect(mockUpdateCart).toHaveBeenCalledWith('variant-1', 1, expect.objectContaining({ sellingPaise: '3700' }));
});

test('groups variants into one tile and picks the size in the sheet', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [
    { productId: 'apple', name: 'Apple', description: 'Crisp', categoryId: 'fruit', categoryName: 'Fruit', variantId: 'apple-100', variantName: '100 g', sellingPaise: '3000', mrpPaise: '3500', discountPercent: 14, images: [] },
    { productId: 'apple', name: 'Apple', description: 'Crisp', categoryId: 'fruit', categoryName: 'Fruit', variantId: 'apple-400', variantName: '400 g', sellingPaise: '9000', mrpPaise: '10000', discountPercent: 10, images: [] },
  ] });
  await render(<Catalog />);
  expect(await screen.findByText('Apple')).toBeTruthy();
  expect(screen.getAllByText('Apple')).toHaveLength(1);
  expect(screen.getByText(/\+1 sizes/)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('View Apple'));
  expect(await screen.findByText('Quantity')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Choose 400 g'));
  await fireEvent.press(screen.getByText('Add to cart'));
  expect(mockUpdateCart).toHaveBeenCalledWith('apple-400', 1, expect.objectContaining({ sellingPaise: '9000' }));
});

test('merges live-shaped weight products into one Apple tile (REWORK-1)', async () => {
  // Exact live DB shape: separate products, weight in name, "Standard pack" variant.
  const seed = (g: number, price: string) => ({
    productId: `01800000-0000-7000-8003-${String(g).padStart(12, '0')}`,
    name: `Apple ${g} g`, description: 'Fresh', categoryId: 'produce', categoryName: 'Produce',
    variantId: `var-${g}`, variantName: 'Standard pack', sellingPaise: price, mrpPaise: price, discountPercent: 0, images: [],
  });
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [seed(100, '3000'), seed(200, '5000'), seed(1000, '9000')] });
  await render(<Catalog />);
  expect(await screen.findByText('Apple')).toBeTruthy();
  expect(screen.getAllByText('Apple')).toHaveLength(1);
  expect(screen.queryByText('Apple 100 g')).toBeNull();
  expect(screen.queryByText('Apple 1000 g')).toBeNull();
  expect(screen.getByText(/\+2 sizes/)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('View Apple 100 g'));
  expect(await screen.findByText('Quantity')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Choose 1000 g'));
  await fireEvent.press(screen.getByText('Add to cart'));
  expect(mockUpdateCart).toHaveBeenCalledWith('var-1000', 1, expect.objectContaining({ sellingPaise: '9000' }));
});

test('shows eight products first and expands with Show more', async () => {
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: Array.from({ length: 10 }, (_, i) => ({
    productId: `p-${i}`, name: `Product ${i}`, description: 'Fresh', categoryId: 'c', categoryName: 'Dairy',
    variantId: `v-${i}`, variantName: '500 ml', sellingPaise: '1000', mrpPaise: '1000', discountPercent: 0, images: [],
  })) });
  await render(<Catalog />);
  expect(await screen.findByText('Product 0')).toBeTruthy();
  expect(screen.queryByText('Product 9')).toBeNull();
  expect(screen.getByText(/Show more/)).toBeTruthy();
  await fireEvent.press(screen.getByText(/Show more/));
  expect(screen.getByText('Product 9')).toBeTruthy();
});

test('Audit-5 Area2: sheet includes preview siblings missing from loaded store page', async () => {
  // Addressed path: only Apple 100 g is in the loaded store page; the full
  // preview (already fetched) also has 1000 g. Opening the sheet must
  // offer 1000 g even though it is on an unloaded cursor page.
  // IMPORTANT (Audit-6): Catalog derives selectedAddress from
  // addresses.find(id) (Catalog.tsx:137-138), so addresses MUST contain
  // the selected id — otherwise the component falls back to preview mode
  // and this test would pass even on the pre-fix code.
  const storeSeed = (g: number, price: string) => ({
    productId: `01800000-0000-7000-8003-${String(g).padStart(12, '0')}`,
    name: `Apple ${g} g`, description: 'Fresh', categoryId: 'produce', categoryName: 'Produce',
    variantId: `var-${g}`, variantName: 'Standard pack', sellingPaise: price, mrpPaise: price, discountPercent: 0, images: [], availability: 'IN_STOCK',
  });
  // Real preview shape: no availability field.
  const previewSeed = (g: number, price: string) => {
    const { availability: _drop, ...rest } = storeSeed(g, price);
    return rest;
  };
  mockState.selectedAddress = '01800000-0000-7000-8001-000000000001';
  mockState.addresses = [{ id: '01800000-0000-7000-8001-000000000001', line1: 'Test Street' }];
  mockState.products = [storeSeed(100, '3000')];
  jest.mocked(customerApi.catalogPreview).mockResolvedValue({ items: [previewSeed(100, '3000'), previewSeed(1000, '9000')] });
  await render(<Catalog />);
  expect(await screen.findByText('Apple')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('View Apple 100 g'));
  expect(await screen.findByText('Quantity')).toBeTruthy();
  expect(screen.getByLabelText('Choose 1000 g')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Choose 1000 g'));
  await fireEvent.press(screen.getByText('Add to cart'));
  expect(mockUpdateCart).toHaveBeenCalledWith('var-1000', 1, expect.objectContaining({ sellingPaise: '9000' }));
});
