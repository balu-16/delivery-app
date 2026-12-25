/// <reference types="jest" />
/**
 * Contract v2 building blocks: snapshot state/value/lists, the shared
 * sensitive deny-list, agent-visible dialogs (Alert replacement), and the
 * chat "Do it on screen" card.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { buildScreenSnapshot, isSensitiveId, isSubmitAllowed } from '../src/agent/screen-snapshot';
import { normalizeDecision } from '../src/agent/screen-agent';
import { registerAgentList, resetAgentRegistry, setAgentRoute, getRegisteredTarget, useAgentUiStore } from '../store/agentUiStore';
import { DialogHost } from '../components/ui/DialogHost';
import { showDialog, useDialogStore } from '../src/ui/dialog';
import { AssistantCard } from '../components/connected/AssistantCard';

const rect = { x: 10, y: 100, width: 120, height: 40 };
afterEach(() => {
  resetAgentRegistry();
  setAgentRoute(null);
  useDialogStore.setState({ queue: [] });
});

test('snapshot carries state, input values (masked when secure) and full list summaries for the current route', async () => {
  setAgentRoute('/cart');
  const reg = useAgentUiStore.getState().registerTarget;
  reg('cart.coupon-input', { measure: async () => rect, setText: () => undefined, meta: { label: 'Offer code box', kind: 'input', value: 'SAVE10' } });
  reg('cart.place-order', { measure: async () => ({ ...rect, y: 300 }), meta: { label: 'Place order button', kind: 'button', state: { disabled: true } } });
  reg('pin.field', { measure: async () => ({ ...rect, y: 200 }), setText: () => undefined, meta: { label: 'Code', kind: 'input', value: '4821', secure: true } });
  reg('chip.all', { measure: async () => ({ ...rect, y: 50 }), activate: () => undefined, meta: { label: 'All filter', kind: 'button', state: { selected: true, disabled: false } } });
  registerAgentList('cart-lines', { items: Array.from({ length: 45 }, (_, i) => ({ key: `v${i}`, label: `Item ${i}` })), total: 45, visibleStart: 20 });
  setAgentRoute('/home');
  registerAgentList('products', { items: [{ key: 'x', label: 'Other screen' }] });
  const snapshot = await buildScreenSnapshot('/cart');
  const byId = Object.fromEntries(snapshot.elements.map((el) => [el.id, el]));
  expect(byId['cart.coupon-input']!.value).toBe('SAVE10');
  expect(byId['pin.field']!.value).toBe('•••');
  // Deny-list wins over the reported kind; only true state flags are sent.
  expect(byId['cart.place-order']!).toMatchObject({ kind: 'sensitive', state: { disabled: true } });
  expect(byId['chip.all']!.state).toEqual({ selected: true });
  expect(snapshot.lists).toHaveLength(1);
  const list = snapshot.lists![0]!;
  expect(list).toMatchObject({ listId: 'cart-lines', total: 45, visibleStart: 20 });
  // Capped at 30 items, windowed around what is on screen.
  expect(list.items).toHaveLength(30);
  expect(list.items.map((item) => item.key)).toContain('v20');
});

test('shared deny-list and submit allow-list (same rules the server enforces)', () => {
  for (const id of ['cart.place-order', 'address-form.save', 'address-panel.confirm-location', 'orders.cancel-confirm', 'addresses.delete:a1', 'profile.signout', 'permission.allow', 'dialog.destructive:delete', 'dialog.default:start-new-chat', 'agent-card:c1.approve', 'referrals.share']) {
    expect(isSensitiveId(id)).toBe(true);
  }
  for (const id of ['cart:item:v1.plus', 'dialog.cancel:keep', 'tab.cart', 'catalog.search', 'orders.reorder']) expect(isSensitiveId(id)).toBe(false);
  expect(isSubmitAllowed('catalog.search')).toBe(true);
  expect(isSubmitAllowed('support.message')).toBe(false);
});

test('normalizeDecision accepts the v2 actions and rejects malformed output', () => {
  expect(normalizeDecision({ action: 'scrollTo', listId: 'orders', key: 'o-1' })).toEqual({ action: 'scrollTo', listId: 'orders', key: 'o-1' });
  expect(normalizeDecision({ action: 'scroll', direction: 'up' })).toEqual({ action: 'scroll', direction: 'up' });
  expect(normalizeDecision({ action: 'done', failure: 'quota', say: 'x' })).toEqual({ action: 'done', failure: 'quota', say: 'x' });
  expect(normalizeDecision({ action: 'launch-rocket' })).toBeNull();
  expect(normalizeDecision('tap')).toBeNull();
  expect(normalizeDecision({ action: 'tap', targetId: 'x'.repeat(500) })).toEqual({ action: 'tap' });
});

test('DialogHost: dialog text and buttons are agent-visible; only Cancel is pressable by the agent', async () => {
  setAgentRoute('/addresses');
  const onDelete = jest.fn();
  await render(<DialogHost />);
  await act(async () => { showDialog('Delete this address?', 'It will be removed.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: onDelete }]); });
  expect(screen.getByText('Delete this address?')).toBeTruthy();
  const destructive = getRegisteredTarget('dialog.destructive:delete');
  expect(destructive?.target.meta?.kind).toBe('sensitive');
  expect(destructive?.target.activate).toBeUndefined();
  expect(getRegisteredTarget('dialog.message')?.target.meta?.label).toContain('Delete this address?');
  const cancel = getRegisteredTarget('dialog.cancel:cancel');
  expect(cancel?.target.activate).toBeTruthy();
  await act(async () => { await cancel!.target.activate!(); });
  expect(screen.queryByText('Delete this address?')).toBeNull();
  expect(onDelete).not.toHaveBeenCalled();
  // A human can still confirm.
  await act(async () => { showDialog('Delete this address?', undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: onDelete }]); });
  await act(async () => { fireEvent.press(screen.getByLabelText('Delete')); });
  expect(onDelete).toHaveBeenCalledTimes(1);
});

test('screen_task card: shows the prepared change and starts it only on the human tap', async () => {
  const onAction = jest.fn();
  await render(<AssistantCard card={{ cardId: 'c1', type: 'screen_task', payload: { title: 'Add 2 × Toned Milk', task: 'Add 2 × Toned Milk 500 ml to the cart' } }} busy={false} onDecision={jest.fn()} onAction={onAction} onReview={jest.fn()} />);
  expect(screen.getByText('Add 2 × Toned Milk')).toBeTruthy();
  // The agent itself can see but never press it.
  expect(getRegisteredTarget('agent-card:c1.screen-task')?.target.activate).toBeUndefined();
  expect(onAction).not.toHaveBeenCalled();
  await act(async () => { fireEvent.press(screen.getByLabelText('Do it on screen')); });
  expect(onAction).toHaveBeenCalledWith('c1', 'screen_task', { task: 'Add 2 × Toned Milk 500 ml to the cart' });
  expect(screen.getByText('Milo is doing this on screen.')).toBeTruthy();
});

test('registry: the same id on stacked screens resolves to the current one; global targets follow their routes', async () => {
  const reg = useAgentUiStore.getState().registerTarget;
  const pressed: string[] = [];
  setAgentRoute('/addresses');
  reg('header.back', { measure: async () => rect, activate: () => { pressed.push('addresses'); }, meta: { label: 'Back button', kind: 'button' } });
  setAgentRoute('/wallet');
  reg('header.back', { measure: async () => rect, activate: () => { pressed.push('wallet'); }, meta: { label: 'Back button', kind: 'button' } });
  reg('tab.cart', { measure: async () => ({ ...rect, y: 800 }), activate: () => undefined, meta: { label: 'Cart tab', kind: 'tab' }, routes: ['/home', '/cart'] });
  reg('permission.message', { measure: async () => ({ ...rect, y: 400 }), meta: { label: 'Permission prompt: Use your location', kind: 'text' }, anyRoute: true });
  await getRegisteredTarget('header.back')!.target.activate!();
  expect(pressed).toEqual(['wallet']);
  setAgentRoute('/addresses');
  await getRegisteredTarget('header.back')!.target.activate!();
  expect(pressed).toEqual(['wallet', 'addresses']);
  const onAddresses = (await buildScreenSnapshot('/addresses')).elements.map((el) => el.id);
  expect(onAddresses).toEqual(expect.arrayContaining(['header.back', 'permission.message']));
  expect(onAddresses).not.toContain('tab.cart');
  setAgentRoute('/cart');
  const onCart = (await buildScreenSnapshot('/cart')).elements.map((el) => el.id);
  expect(onCart).toEqual(expect.arrayContaining(['tab.cart', 'permission.message']));
  expect(onCart).not.toContain('header.back');
});

test('AgentInfo exposes visible text (totals, status) as read-only snapshot elements', async () => {
  const { AgentInfo } = require('../components/ui/AgentInfo');
  const { Text } = require('react-native');
  setAgentRoute('/cart');
  await render(<AgentInfo agentId="cart.summary" label="Order summary: items ₹146.00, total ₹166.00"><Text>Order summary</Text></AgentInfo>);
  const target = getRegisteredTarget('cart.summary');
  expect(target?.target.meta).toMatchObject({ kind: 'text', label: 'Order summary: items ₹146.00, total ₹166.00' });
  expect(target?.target.activate).toBeUndefined();
});

test('an open sheet, dialog or prompt hides the covered screen from the snapshot (a human cannot reach it either)', async () => {
  setAgentRoute('/products');
  const reg = useAgentUiStore.getState().registerTarget;
  reg('product:v1.add', { measure: async () => rect, activate: () => undefined, meta: { label: 'Add milk', kind: 'add-button' } });
  registerAgentList('products', { items: [{ key: 'v1', label: 'Milk' }] });
  expect((await buildScreenSnapshot('/products')).elements.map((el) => el.id)).toEqual(['product:v1.add']);
  const cleanup = reg('permission.decline', { measure: async () => ({ ...rect, y: 600 }), meta: { label: 'Not now button', kind: 'sensitive' }, anyRoute: true, overlay: true });
  const covered = await buildScreenSnapshot('/products');
  expect(covered.elements.map((el) => el.id)).toEqual(['permission.decline']);
  expect(covered.lists).toBeUndefined();
  cleanup();
  expect((await buildScreenSnapshot('/products')).elements.map((el) => el.id)).toEqual(['product:v1.add']);
});
