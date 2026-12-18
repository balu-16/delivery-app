/// <reference types="jest" />
import { agentStrings } from '../src/agent/strings';
import {
  addressFlow,
  cartFlow,
  offersFlow,
  orderReviewFlow,
  reorderFlow,
  searchAndAddFlow,
  showProductsFlow,
  ticketFlow,
  trackOrderFlow,
} from '../src/agent/ui-flows';
import type { UiStep } from '../src/agent/ui-runner';

const t = agentStrings('en');
const kinds = (steps: UiStep[]) => steps.map(step => step.kind);

test('searchAndAddFlow visibly searches, highlights the card and visual-taps +', () => {
  const steps = searchAndAddFlow(t, { query: 'milk', name: 'A2 milk', variantId: 'v1' });
  expect(kinds(steps)).toEqual(['narrate', 'navigate', 'focus', 'type', 'submit', 'wait', 'highlight', 'tap', 'narrate']);
  expect(steps[1]).toMatchObject({ kind: 'navigate', route: '/products' });
  expect(steps[3]).toMatchObject({ kind: 'type', target: 'catalog.search', text: 'milk' });
  expect(steps[6]).toMatchObject({ kind: 'highlight', target: 'product:v1' });
  expect(steps[7]).toMatchObject({ kind: 'tap', target: 'product:v1.add', activate: false });
  expect(steps[0]).toMatchObject({ kind: 'narrate', text: expect.stringContaining('milk') });
});

test('reorderFlow is the same visible search-and-add', () => {
  const params = { query: 'curd', name: 'Curd cup', variantId: 'v9' };
  expect(reorderFlow(t, params)).toEqual(searchAndAddFlow(t, params));
});

test('cartFlow highlights the already-open cart screen (caller navigates)', () => {
  const steps = cartFlow(t);
  expect(steps[0]).toMatchObject({ kind: 'wait' });
  expect(steps[steps.length - 1]).toMatchObject({ kind: 'highlight', target: 'cart.screen' });
});

test('showProductsFlow highlights the search box (caller navigates)', () => {
  const steps = showProductsFlow(t);
  expect(steps[0]).toMatchObject({ kind: 'wait' });
  expect(steps[steps.length - 1]).toMatchObject({ kind: 'highlight', target: 'catalog.search' });
});

test('addressFlow types only present fields and ends paused at Save (no auto-save)', () => {
  const steps = addressFlow(t, { contact: 'Rakesh', pincode: '522001', phone: '9999999999' });
  expect(kinds(steps)).toEqual(['wait', 'focus', 'type', 'focus', 'type', 'focus', 'type', 'pauseForUser']);
  const types = steps.filter(step => step.kind === 'type');
  expect(types).toEqual([
    expect.objectContaining({ target: 'address.contact', text: 'Rakesh' }),
    expect.objectContaining({ target: 'address.pincode', text: '522001' }),
    expect.objectContaining({ target: 'address.phone', text: '9999999999' }),
  ]);
  expect(steps[steps.length - 1]).toMatchObject({ kind: 'pauseForUser', target: 'address.save' });
});

test('ticketFlow types the draft on the already-open support screen and pauses at Send (no auto-send)', () => {
  const steps = ticketFlow(t, { message: 'My milk was sour' });
  expect(steps[0]).toMatchObject({ kind: 'wait' });
  expect(steps).toContainEqual(expect.objectContaining({ kind: 'type', target: 'support.message', text: 'My milk was sour' }));
  expect(steps[steps.length - 1]).toMatchObject({ kind: 'pauseForUser', target: 'support.send' });
});

test('trackOrderFlow highlights the given order or the latest order', () => {
  expect(trackOrderFlow(t, { orderId: 'o-1' })[2]).toMatchObject({ kind: 'highlight', target: 'orders:o-1' });
  expect(trackOrderFlow(t)[2]).toMatchObject({ kind: 'highlight', target: 'orders.latest' });
  expect(trackOrderFlow(t)[0]).toMatchObject({ kind: 'navigate', route: '/my-dairy' });
});

test('offersFlow navigates home and highlights the offers card', () => {
  const steps = offersFlow(t);
  expect(steps[0]).toMatchObject({ kind: 'navigate', route: '/home' });
  expect(steps[steps.length - 1]).toMatchObject({ kind: 'highlight', target: 'home.offers' });
});

test('orderReviewFlow never places an order: narration + pause only', () => {
  const steps = orderReviewFlow(t);
  expect(steps[steps.length - 1].kind).toBe('pauseForUser');
});

test('no flow auto-activates a target (human confirmation stays in charge)', () => {
  const all: UiStep[][] = [
    searchAndAddFlow(t, { query: 'milk', name: 'A2 milk', variantId: 'v1' }),
    reorderFlow(t, { query: 'milk', name: 'A2 milk', variantId: 'v1' }),
    cartFlow(t),
    showProductsFlow(t),
    addressFlow(t, { contact: 'Rakesh', line1: 'Street 1', line2: 'Area', pincode: '522001', phone: '9999999999' }),
    ticketFlow(t, { message: 'help' }),
    trackOrderFlow(t, { orderId: 'o-1' }),
    offersFlow(t),
    orderReviewFlow(t),
  ];
  for (const steps of all) {
    for (const step of steps) {
      if (step.kind === 'tap') expect(step.activate).not.toBe(true);
    }
  }
});
