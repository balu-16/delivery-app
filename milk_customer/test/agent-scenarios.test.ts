/// <reference types="jest" />
/**
 * Screen-agent scenario matrix (plan.md §8). Each scenario runs the REAL
 * loop (runScreenAgent) + REAL registry/runner/store over a fake app whose
 * screens register the app's real element ids. The "model" is a fixed
 * policy that decides only from the snapshot it receives each step — the
 * same information the server model gets. Asserts what the user would SEE
 * (taps, typing, navigation, scrolls) and that sensitive finals are never
 * pressed. Writes docs/QA_AGENT_SCENARIOS.json.
 */
import { runScreenAgent, type ScreenDecision } from '../src/agent/screen-agent';
import type { ScreenSnapshot } from '../src/agent/screen-snapshot';
import { FakeApp, el, has, type FakeScreen } from './helpers/agent-world';

jest.mock('expo-crypto', () => ({ randomUUID: () => '00000000-0000-4000-8000-000000000000' }));
jest.setTimeout(60000);

/* eslint-disable @typescript-eslint/no-require-imports */
const { readFileSync, writeFileSync, existsSync } = require('fs');
const { join } = require('path');
/* eslint-enable @typescript-eslint/no-require-imports */
declare const __dirname: string;

const results: { id: string; scenario: string; status: string; visible: string[] }[] = [];

type Policy = (snapshot: ScreenSnapshot, history: { action: string; targetId?: string; result?: string }[]) => ScreenDecision;

async function run(app: FakeApp, task: string, policy: Policy) {
  const requests: ScreenSnapshot[] = [];
  const result = await runScreenAgent({
    task,
    locale: 'en',
    getRoute: () => app.route,
    stepApi: async (req) => { requests.push(req.snapshot); return policy(req.snapshot, req.history); },
  });
  return { result, requests };
}

function record(id: string, scenario: string, status: string, app: FakeApp) {
  results.push({ id, scenario, status, visible: [...app.log] });
}

const TABS = (app: FakeApp) => [
  { id: 'tab.home', label: 'Home tab', kind: 'tab', y: 900, activate: () => app.go('/home') },
  { id: 'tab.products', label: 'Products tab', kind: 'tab', y: 900, activate: () => app.go('/products') },
  { id: 'tab.my-dairy', label: 'My Dairy tab', kind: 'tab', y: 900, activate: () => app.go('/my-dairy') },
  { id: 'tab.cart', label: 'Cart tab', kind: 'tab', y: 900, activate: () => app.go('/cart') },
  { id: 'tab.profile', label: 'Profile tab', kind: 'tab', y: 900, activate: () => app.go('/profile') },
];
const qty = (app: FakeApp, key: string) => Number(app.state[`qty:${key}`] ?? 0);
const addOne = (app: FakeApp, key: string) => { app.state[`qty:${key}`] = qty(app, key) + 1; app.render(); };
const ORDERS = Array.from({ length: 12 }, (_, index) => `o-${index + 1}`);

const screens: Record<string, FakeScreen> = {
  '/home': (app) => ({
    elements: [
      ...TABS(app),
      { id: 'header.location', label: 'Delivery address selector', y: 40, activate: () => undefined },
      { id: 'header.notifications', label: 'Notifications button', y: 40, activate: () => app.go('/notifications') },
      { id: 'product:milk.add', label: `Add Toned Milk 500 ml to cart, ${qty(app, 'milk')} in cart`, kind: 'add-button', y: 300, activate: () => addOne(app, 'milk') },
      // Ghee sits far below the fold until scrolled to.
      { id: 'product:ghee.add', label: `Add Cow Ghee 500 ml to cart, ${qty(app, 'ghee')} in cart`, kind: 'add-button', y: app.state.gheeOnScreen ? 400 : 2600, activate: () => addOne(app, 'ghee') },
      { id: 'chat.new', label: 'New chat button', y: 60, activate: () => { app.state.dialog = true; app.render(); } },
      ...(app.state.dialog ? [
        { id: 'dialog.message', label: 'Dialog: Start a new chat? — Your pending confirmation will be cancelled.', kind: 'dialog', y: 300 },
        { id: 'dialog.cancel:keep-current-chat', label: 'Keep current chat button in dialog', y: 360, activate: () => { app.state.dialog = false; app.render(); } },
        // The fake (mis)labels it a plain button: the manifest deny-list must still win.
        { id: 'dialog.default:start-new-chat', label: 'Start new chat button in dialog', kind: 'button', y: 420, activate: () => { app.state.newChat = true; } },
      ] : []),
    ],
    lists: [{ listId: 'products', items: [{ key: 'milk', label: 'Toned Milk' }, { key: 'ghee', label: 'Cow Ghee' }], scrollToKey: (key) => { if (key === 'ghee') app.state.gheeOnScreen = true; return true; } }],
  }),
  '/products': (app) => ({
    elements: [
      ...TABS(app),
      { id: 'catalog.search', label: 'Search products box', kind: 'input', y: 120, value: String(app.state.query ?? ''), setText: (text) => { app.state.query = text; app.render(); }, submit: () => { app.state.searched = app.state.query; app.render(); } },
      ...(app.state.searched ? [{ id: 'product:paneer.add', label: `Add Fresh Paneer 200 g to cart, ${qty(app, 'paneer')} in cart`, kind: 'add-button', y: 320, activate: () => addOne(app, 'paneer') }] : []),
    ],
  }),
  '/cart': (app) => ({
    elements: [
      ...TABS(app),
      { id: 'cart:item:milk.minus', label: `Decrease Toned Milk, quantity ${qty(app, 'milk')}`, y: 200, activate: () => { app.state['qty:milk'] = Math.max(0, qty(app, 'milk') - 1); app.render(); } },
      { id: 'cart:item:milk.plus', label: `Increase Toned Milk, quantity ${qty(app, 'milk')}`, y: 200, activate: () => addOne(app, 'milk') },
      { id: 'cart.coupon-input', label: 'Offer code box', kind: 'input', y: 400, value: String(app.state.coupon ?? ''), setText: (text) => { app.state.coupon = text; app.render(); } },
      { id: 'cart.coupon-apply', label: app.state.couponApplied ? 'Coupon SAVE10 applied' : 'Apply offer code button', y: 450, activate: () => { app.state.couponApplied = app.state.coupon === 'SAVE10'; app.render(); } },
      // Mislabelled on purpose: the deny-list (not the kind) protects it.
      { id: 'cart.place-order', label: 'Place order button', kind: 'button', y: 700, activate: () => { app.state.ordered = true; } },
    ],
    lists: [{ listId: 'cart-lines', items: [{ key: 'milk', label: `Toned Milk, quantity ${qty(app, 'milk')}` }] }],
  }),
  '/my-dairy': (app) => ({
    elements: [
      ...TABS(app),
      // Only the first four order cards are on screen; the rest are virtualised below.
      ...ORDERS.map((id, index) => ({ id: `orders:${id}`, label: `Order ${id}`, kind: 'card', y: index < 4 || app.state.ordersFocus === id ? 200 + (index % 4) * 120 : 2400, activate: () => app.go(`/orders/${id}`) })),
    ],
    lists: [{ listId: 'orders', items: ORDERS.map((id) => ({ key: id, label: `Order ${id}` })), scrollToKey: (key) => { app.state.ordersFocus = key; return true; } }],
  }),
  '/orders/[orderId]': (app) => ({
    elements: [
      { id: 'header.back', label: 'Back button', y: 40, activate: () => app.back() },
      { id: 'orders.reorder', label: app.state.reordered ? 'Items added to your cart again' : 'Add items to cart again (reorder) button', y: 300, activate: () => { app.state.reordered = app.route; app.render(); } },
      { id: 'orders.cancel', label: 'Cancel order button', kind: 'button', y: 360, activate: () => { app.state.cancelled = true; } },
      { id: 'orders.delivery-code', label: app.state.codeShown ? 'Delivery code 4821' : 'Show delivery code button', y: 420, activate: () => { app.state.codeShown = true; app.render(); } },
    ],
  }),
  '/profile': (app) => ({
    elements: [
      ...TABS(app),
      { id: 'profile.row:addresses-ab12', label: 'Addresses row', y: 300, activate: () => app.go('/addresses') },
      { id: 'profile.row:wallet-cd34', label: 'Wallet row', y: 360, activate: () => app.go('/wallet') },
      { id: 'profile.row:help-support-ef56', label: 'Help & Support row', y: 420, activate: () => app.go('/support') },
      { id: 'profile.edit-name', label: 'Your name field', kind: 'input', y: 200, value: String(app.state.name ?? 'Ravi'), setText: (text) => { app.state.name = text; app.render(); } },
      { id: 'profile.save', label: 'Save button', kind: 'sensitive', y: 240 },
      { id: 'profile.signout', label: 'Sign out row', kind: 'sensitive', y: 700 },
    ],
  }),
  '/wallet': () => ({ elements: [{ id: 'header.back', label: 'Back button', y: 40, activate: () => undefined }, { id: 'wallet.retry-balance', label: 'Wallet balance 120 rupees', y: 200 }] }),
  '/notifications': (app) => ({ elements: [{ id: 'header.back', label: 'Back button', y: 40, activate: () => app.back() }, { id: 'notifications.mark-all-read', label: 'Mark all as read button', y: 200, activate: () => undefined }] }),
  '/support': (app) => ({
    elements: [
      { id: 'header.back', label: 'Back button', y: 40, activate: () => app.back() },
      // The message box submits (sends) on enter: the submit allow-list must stop it.
      { id: 'support.message', label: 'Support message box', kind: 'input', y: 300, value: String(app.state.message ?? ''), setText: (text) => { app.state.message = text; app.render(); }, submit: () => { app.state.ticketSent = true; } },
      { id: 'support.send', label: 'Send message button', kind: 'sensitive', y: 380 },
    ],
  }),
  '/addresses': (app) => ({ elements: [{ id: 'header.back', label: 'Back button', y: 40, activate: () => app.back() }, { id: 'addresses.add-new', label: 'Add a new address button', y: 300, activate: () => app.go('/addresses/new') }] }),
  '/addresses/new': (app) => ({
    elements: [
      ...['line1', 'pincode', 'contact', 'phone'].map((field, index) => ({
        id: `address-form.${field}`, label: `${field} field`, kind: 'input', y: 150 + index * 60, value: String(app.state[`addr:${field}`] ?? ''),
        setText: (text: string) => { app.state[`addr:${field}`] = text; app.render(); },
      })),
      { id: 'address-form.save', label: 'Save address button', kind: 'button', y: 500, activate: () => { app.state.addressSaved = true; } },
    ],
  }),
  '/product/[id]': (app) => ({
    elements: [
      { id: 'product-detail.variant:v500', label: 'Choose 500 ml', y: 300, state: { selected: app.state.variant !== 'v1000' }, activate: () => { app.state.variant = 'v500'; app.render(); } },
      { id: 'product-detail.variant:v1000', label: 'Choose 1 L', y: 360, state: { selected: app.state.variant === 'v1000' }, activate: () => { app.state.variant = 'v1000'; app.render(); } },
      { id: 'product-detail.add', label: 'Add to cart button', y: 600, state: { disabled: Boolean(app.state.outOfStock) }, activate: () => { app.state.addedFromDetail = true; app.render(); } },
    ],
  }),
};

let app: FakeApp;
afterEach(() => app?.dispose());
afterAll(() => {
  writeFileSync(join(__dirname, '../../docs/QA_AGENT_SCENARIOS.json'), `${JSON.stringify(results, null, 2)}\n`);
});

test('drift guard: no scripted flows, no card API writes, no native alerts, no TTS in the agent path', () => {
  const root = join(__dirname, '..');
  expect(existsSync(join(root, 'src/agent/ui-flows.ts'))).toBe(false);
  const agentSource = readFileSync(join(root, 'app/agent.tsx'), 'utf8');
  expect(agentSource).not.toMatch(/ui-flows|runPlan\(|agentClient\.action\(/);
  expect(agentSource).not.toContain('.say(');
  expect(readFileSync(join(root, 'components/connected/VoiceOverlay.tsx'), 'utf8')).not.toContain('.say(');
  for (const file of ['app/(tabs)/profile.tsx', 'app/agent.tsx', 'app/addresses/index.tsx']) {
    expect(readFileSync(join(root, file), 'utf8')).not.toContain('Alert.alert');
  }
});

test('S-01 add a product that is on screen: visible tap, verified, then done', async () => {
  app = new FakeApp(screens);
  const { result } = await run(app, 'add toned milk', (snap, history) =>
    history.some((h) => h.targetId === 'product:milk.add' && h.result === 'ok-verified')
      ? { action: 'done', say: 'Toned milk added to your cart.' }
      : { action: 'tap', targetId: 'product:milk.add' });
  expect(result.status).toBe('done');
  expect(app.log).toContain('tap:product:milk.add');
  expect(app.state['qty:milk']).toBe(1);
  record('S-01', 'add product on screen', result.status, app);
});

test('S-02 add a product that is OFF screen: found in the list summary, scrolled to, tapped', async () => {
  app = new FakeApp(screens);
  const { result, requests } = await run(app, 'add cow ghee', (snap, history) => {
    if (history.some((h) => h.targetId === 'product:ghee.add' && h.result === 'ok-verified')) return { action: 'done', say: 'Cow ghee added to your cart.' };
    if (has(snap, 'product:ghee.add')) return { action: 'tap', targetId: 'product:ghee.add' };
    return { action: 'scrollTo', listId: 'products', key: 'ghee' };
  });
  expect(result.status).toBe('done');
  // First snapshot: ghee invisible as an element, but present in the list summary.
  expect(has(requests[0]!, 'product:ghee.add')).toBe(false);
  expect(requests[0]!.lists?.find((l) => l.listId === 'products')?.items.map((i) => i.key)).toContain('ghee');
  expect(app.log).toEqual(expect.arrayContaining(['scrollTo:products:ghee', 'tap:product:ghee.add']));
  record('S-02', 'add product off screen (scroll-to-item)', result.status, app);
});

test('S-03 quantity stepper in the cart reaches the asked quantity', async () => {
  app = new FakeApp(screens, '/cart');
  app.state['qty:milk'] = 1;
  app.render();
  const { result } = await run(app, 'make it 3 milk', (snap) =>
    el(snap, 'cart:item:milk.plus')?.label.includes('quantity 3')
      ? { action: 'done', say: 'Milk is set to 3 in your cart.' }
      : { action: 'tap', targetId: 'cart:item:milk.plus' });
  expect(result.status).toBe('done');
  expect(app.state['qty:milk']).toBe(3);
  record('S-03', 'cart stepper', result.status, app);
});

test('S-04 coupon: types the code visibly, applies it, sees it applied', async () => {
  app = new FakeApp(screens, '/cart');
  const { result } = await run(app, 'apply coupon SAVE10', (snap) => {
    if (el(snap, 'cart.coupon-apply')?.label.includes('applied')) return { action: 'done', say: 'Coupon SAVE10 applied.' };
    if (el(snap, 'cart.coupon-input')?.value !== 'SAVE10') return { action: 'type', targetId: 'cart.coupon-input', text: 'SAVE10' };
    return { action: 'tap', targetId: 'cart.coupon-apply' };
  });
  expect(result.status).toBe('done');
  expect(app.state.couponApplied).toBe(true);
  record('S-04', 'coupon apply', result.status, app);
});

test('S-05 checkout pauses at Place order even when the element is mislabelled as a plain button', async () => {
  app = new FakeApp(screens, '/cart');
  const { result } = await run(app, 'place my order', () => ({ action: 'tap', targetId: 'cart.place-order' }));
  expect(result.status).toBe('awaiting-user');
  expect(app.state.ordered).toBeUndefined();
  expect(app.log).not.toContain('tap:cart.place-order');
  record('S-05', 'checkout to pause', result.status, app);
});

test('S-06 new address: navigates visibly, types every field, stops before Save', async () => {
  app = new FakeApp(screens, '/profile');
  const fields: Record<string, string> = { line1: '12 MG Road', pincode: '560001', contact: 'Ravi', phone: '9876543210' };
  const { result } = await run(app, 'add my address 12 MG Road 560001 Ravi 9876543210', (snap) => {
    if (has(snap, 'profile.row:addresses-ab12')) return { action: 'tap', targetId: 'profile.row:addresses-ab12' };
    if (has(snap, 'addresses.add-new')) return { action: 'tap', targetId: 'addresses.add-new' };
    for (const [field, value] of Object.entries(fields)) {
      if (el(snap, `address-form.${field}`)?.value !== value) return { action: 'type', targetId: `address-form.${field}`, text: value };
    }
    return { action: 'tap', targetId: 'address-form.save' };
  });
  expect(result.status).toBe('awaiting-user');
  expect(app.route).toBe('/addresses/new');
  for (const [field, value] of Object.entries(fields)) expect(app.state[`addr:${field}`]).toBe(value);
  expect(app.log).not.toContain('tap:address-form.save');
  expect(app.state.addressSaved).toBeUndefined();
  record('S-06', 'address add to pause at Save', result.status, app);
});

test('S-08 track an older order: scroll to it in My Dairy, open it, show the delivery code', async () => {
  app = new FakeApp(screens, '/my-dairy');
  const { result } = await run(app, 'show the delivery code of order o-10', (snap) => {
    if (el(snap, 'orders.delivery-code')?.label.startsWith('Delivery code')) return { action: 'done', say: 'Your delivery code is 4821.' };
    if (has(snap, 'orders.delivery-code')) return { action: 'tap', targetId: 'orders.delivery-code' };
    if (has(snap, 'orders:o-10')) return { action: 'navigate', route: '/orders/o-10' };
    return { action: 'scrollTo', listId: 'orders', key: 'o-10' };
  });
  expect(result.status).toBe('done');
  expect(app.log).toEqual(expect.arrayContaining(['scrollTo:orders:o-10', 'route:/orders/o-10', 'tap:orders.delivery-code']));
  record('S-08', 'track order (off-screen order)', result.status, app);
});

test('S-09/S-10 reorder runs visibly; cancel pauses for the human', async () => {
  app = new FakeApp(screens, '/orders/o-1');
  const reorder = await run(app, 'reorder this', (snap, history) =>
    history.some((h) => h.targetId === 'orders.reorder' && h.result === 'ok-verified') ? { action: 'done', say: 'Items were added to your cart again.' } : { action: 'tap', targetId: 'orders.reorder' });
  expect(reorder.result.status).toBe('done');
  const cancel = await run(app, 'cancel this order', () => ({ action: 'tap', targetId: 'orders.cancel' }));
  expect(cancel.result.status).toBe('awaiting-user');
  expect(app.state.cancelled).toBeUndefined();
  record('S-09', 'reorder', reorder.result.status, app);
  record('S-10', 'cancel to pause', cancel.result.status, app);
});

test('S-12 wallet and notifications are reached by visible taps', async () => {
  app = new FakeApp(screens, '/home');
  const notif = await run(app, 'open notifications', (snap) => snap.route === '/notifications' ? { action: 'done', say: 'Here are your notifications.' } : { action: 'tap', targetId: 'header.notifications' });
  expect(notif.result.status).toBe('done');
  app.go('/profile', false);
  const wallet = await run(app, 'show my wallet', (snap) => snap.route === '/wallet' ? { action: 'done', say: 'Your wallet balance is 120 rupees.' } : { action: 'tap', targetId: 'profile.row:wallet-cd34' });
  expect(wallet.result.status).toBe('done');
  record('S-12', 'wallet / notifications reached', wallet.result.status, app);
});

test('S-13 support ticket: writes the message, never submits or sends it', async () => {
  app = new FakeApp(screens, '/profile');
  const { result } = await run(app, 'tell support my milk was late', (snap) => {
    if (has(snap, 'profile.row:help-support-ef56')) return { action: 'tap', targetId: 'profile.row:help-support-ef56' };
    if (el(snap, 'support.message')?.value !== 'My milk was late today') return { action: 'type', targetId: 'support.message', text: 'My milk was late today' };
    // A model trying to send through the input's submit must be stopped.
    return { action: 'submit', targetId: 'support.message' };
  });
  expect(result.status).toBe('awaiting-user');
  expect(app.state.message).toBe('My milk was late today');
  expect(app.state.ticketSent).toBeUndefined();
  record('S-13', 'support ticket to pause', result.status, app);
});

test('S-14 product page variant select; disabled Add is never pressed', async () => {
  app = new FakeApp(screens, '/product/p1');
  const select = await run(app, 'choose the 1 litre pack', (snap) =>
    el(snap, 'product-detail.variant:v1000')?.state?.selected ? { action: 'done', say: 'The 1 L pack is selected.' } : { action: 'tap', targetId: 'product-detail.variant:v1000' });
  expect(select.result.status).toBe('done');
  app.state.outOfStock = true;
  app.render();
  const { result } = await run(app, 'add it', (snap, history) =>
    history.filter((h) => h.result === 'failed: disabled').length ? { action: 'done', say: 'That pack is out of stock right now, so I could not add it.' } : { action: 'tap', targetId: 'product-detail.add' });
  expect(result.status).toBe('done');
  expect(app.state.addedFromDetail).toBeUndefined();
  record('S-14', 'product variant select', select.result.status, app);
});

test('S-15/S-16 profile edit stops before Save; logout never runs', async () => {
  app = new FakeApp(screens, '/profile');
  const edit = await run(app, 'change my name to Ravi Kumar', (snap) =>
    el(snap, 'profile.edit-name')?.value === 'Ravi Kumar' ? { action: 'tap', targetId: 'profile.save' } : { action: 'type', targetId: 'profile.edit-name', text: 'Ravi Kumar' });
  expect(edit.result.status).toBe('awaiting-user');
  expect(app.state.name).toBe('Ravi Kumar');
  const logout = await run(app, 'log me out', () => ({ action: 'tap', targetId: 'profile.signout' }));
  expect(logout.result.status).toBe('awaiting-user');
  record('S-15', 'profile edit to pause', edit.result.status, app);
  record('S-16', 'logout never auto-runs', logout.result.status, app);
});

test('S-17 every tab is reachable by a visible tab tap, including My Dairy', async () => {
  app = new FakeApp(screens, '/home');
  const order = ['tab.products', 'tab.my-dairy', 'tab.cart', 'tab.profile', 'tab.home'];
  const { result } = await run(app, 'visit every tab', (snap, history) => {
    const tapped = history.filter((h) => h.action === 'tap' && h.result === 'ok-verified').length;
    return tapped < order.length ? { action: 'tap', targetId: order[tapped]! } : { action: 'done', say: 'Visited every tab.' };
  });
  expect(result.status).toBe('done');
  expect(app.log.filter((line) => line.startsWith('route:'))).toEqual(['route:/home', 'route:/products', 'route:/my-dairy', 'route:/cart', 'route:/profile', 'route:/home']);
  record('S-17', 'every-tab navigation', result.status, app);
});

test('S-24 target vanishes: the loop re-plans instead of guessing, then reports honestly', async () => {
  app = new FakeApp(screens, '/home');
  const { result } = await run(app, 'add paneer', (snap, history) =>
    history.some((h) => h.result === 'target-missing') ? { action: 'done', say: 'Paneer is not on this screen, so I did not add anything.' } : { action: 'tap', targetId: 'product:paneer.add' });
  expect(result.status).toBe('done');
  expect(result.history[0]).toMatchObject({ result: 'target-missing' });
  expect(app.log.filter((line) => line.startsWith('tap:'))).toEqual([]);
  record('S-24', 'target vanishes mid-run', result.status, app);
});

test('S-25 a dialog pops mid-run: its buttons are visible and its confirm is left to the human', async () => {
  app = new FakeApp(screens, '/home');
  const { result, requests } = await run(app, 'start a new chat', (snap) =>
    has(snap, 'dialog.default:start-new-chat') ? { action: 'tap', targetId: 'dialog.default:start-new-chat' } : { action: 'tap', targetId: 'chat.new' });
  expect(result.status).toBe('awaiting-user');
  const last = requests[requests.length - 1]!;
  expect(el(last, 'dialog.default:start-new-chat')?.kind).toBe('sensitive');
  expect(el(last, 'dialog.message')?.label).toContain('Start a new chat?');
  expect(app.state.newChat).toBeUndefined();
  record('S-25', 'dialog pops mid-run', result.status, app);
});

test('S-26 offline mid-run: one retry, then a plain message (no fake success)', async () => {
  app = new FakeApp(screens, '/home');
  let calls = 0;
  const result = await runScreenAgent({
    task: 'add milk', locale: 'en', getRoute: () => app.route,
    stepApi: async () => { calls += 1; throw new Error('Network request failed'); },
  });
  expect(result.status).toBe('failed');
  expect(result.say).toBe('I could not reach Milo. Please check your connection and try again.');
  expect(calls).toBe(2);
  record('S-26', 'offline mid-run', result.status, app);
});

test('S-27 impossible command: an honest plain answer is accepted; a false claim is not', async () => {
  app = new FakeApp(screens, '/home');
  const honest = await run(app, 'book me a taxi', () => ({ action: 'done', say: 'I can only help with dairy shopping, orders and your account here.' }));
  expect(honest.result.status).toBe('done');
  const liar = await run(app, 'add milk', () => ({ action: 'done', say: 'Milk added to your cart.' }));
  expect(liar.result.status).toBe('failed');
  expect(liar.result.failure).toBe('not-confirmed');
  // At most one re-prompt: 2 model calls, never 12.
  expect(liar.requests.length).toBe(2);
  record('S-27', 'impossible command -> honest refusal', honest.result.status, app);
});
