import type { AgentDictionary } from './strings';
import type { UiStep } from './ui-runner';

/**
 * Visible-flow recipes. Each builder returns the exact UiStep sequence
 * the runner performs on screen. Builders are pure (strings in, steps
 * out) so every flow is unit-testable without a device.
 *
 * Sensitive actions are never in a plan: address saving, ticket sending
 * and order placement end at `pauseForUser` — the human taps the real
 * button. Cart adds from agent cards use a visual-only tap on the
 * catalog card while the durable add goes through the existing agent
 * action API exactly once (see agent.tsx cardAction).
 */
export type UiStrings = Pick<
  AgentDictionary,
  | 'taskSearching'
  | 'taskAdding'
  | 'taskAdded'
  | 'taskShowingCart'
  | 'taskProducts'
  | 'taskAddressCheck'
  | 'taskTicketCheck'
  | 'taskOrderReview'
  | 'taskOffers'
  | 'taskTracking'
>;

function fill(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, value), template);
}

export function searchAndAddFlow(
  t: UiStrings,
  params: { query: string; name: string; variantId: string },
): UiStep[] {
  const query = params.query.trim() || params.name;
  return [
    { kind: 'narrate', text: fill(t.taskSearching, { query }) },
    { kind: 'navigate', route: '/products', label: fill(t.taskSearching, { query }) },
    { kind: 'focus', target: 'catalog.search', label: fill(t.taskSearching, { query }) },
    { kind: 'type', target: 'catalog.search', text: query, label: fill(t.taskSearching, { query }) },
    { kind: 'submit', target: 'catalog.search', label: fill(t.taskSearching, { query }) },
    { kind: 'wait', ms: 1100 },
    { kind: 'highlight', target: `product:${params.variantId}`, label: fill(t.taskAdding, { name: params.name }) },
    { kind: 'tap', target: `product:${params.variantId}.add`, label: fill(t.taskAdding, { name: params.name }), activate: false },
    { kind: 'narrate', text: t.taskAdded },
  ];
}

/** Reorder is the same visible search-and-add over a past product. */
export function reorderFlow(
  t: UiStrings,
  params: { query: string; name: string; variantId: string },
): UiStep[] {
  return searchAndAddFlow(t, params);
}

export function showProductsFlow(t: UiStrings): UiStep[] {
  // Caller has already navigated to /products (open_screen branch).
  return [
    { kind: 'wait', ms: 700 },
    { kind: 'highlight', target: 'catalog.search', label: t.taskProducts },
  ];
}

export function cartFlow(t: UiStrings): UiStep[] {
  // Caller has already navigated to /cart (open_screen branch).
  return [
    { kind: 'wait', ms: 700 },
    { kind: 'highlight', target: 'cart.screen', label: t.taskShowingCart },
  ];
}

export interface AddressDraft {
  contact?: string;
  line1?: string;
  line2?: string;
  pincode?: string;
  phone?: string;
}

export function addressFlow(t: UiStrings, draft: AddressDraft): UiStep[] {
  const fields: { id: string; value?: string }[] = [
    { id: 'address.contact', value: draft.contact },
    { id: 'address.line1', value: draft.line1 },
    { id: 'address.line2', value: draft.line2 },
    { id: 'address.pincode', value: draft.pincode },
    { id: 'address.phone', value: draft.phone },
  ];
  const steps: UiStep[] = [{ kind: 'wait', ms: 800 }];
  for (const field of fields) {
    const value = field.value?.trim();
    if (!value) continue;
    steps.push({ kind: 'focus', target: field.id, label: t.taskAddressCheck });
    steps.push({ kind: 'type', target: field.id, text: value, label: t.taskAddressCheck });
  }
  steps.push({ kind: 'pauseForUser', target: 'address.save', text: t.taskAddressCheck });
  return steps;
}

export function ticketFlow(t: UiStrings, params: { message?: string }): UiStep[] {
  // Caller has already navigated to /support (open_screen branch, with
  // any orderId param) — the flow starts on screen, no second push.
  const steps: UiStep[] = [
    { kind: 'wait', ms: 700 },
    { kind: 'focus', target: 'support.message', label: t.taskTicketCheck },
  ];
  const message = params.message?.trim();
  if (message) steps.push({ kind: 'type', target: 'support.message', text: message, label: t.taskTicketCheck });
  steps.push({ kind: 'pauseForUser', target: 'support.send', text: t.taskTicketCheck });
  return steps;
}

export function trackOrderFlow(t: UiStrings, params: { orderId?: string } = {}): UiStep[] {
  // Caller has already navigated to /my-dairy (open_screen branch without
  // an orderId); a valid orderId opens the detail screen directly there.
  return [
    { kind: 'wait', ms: 800 },
    { kind: 'highlight', target: params.orderId ? `orders:${params.orderId}` : 'orders.latest', label: t.taskTracking },
  ];
}

export function offersFlow(t: UiStrings): UiStep[] {
  return [
    { kind: 'navigate', route: '/home', label: t.taskOffers },
    { kind: 'wait', ms: 700 },
    { kind: 'highlight', target: 'home.offers', label: t.taskOffers },
  ];
}

/**
 * Order review: shown before the existing human confirmation gate.
 * The plan itself never places the order — after this narration the
 * caller still requires the user's explicit approve action.
 */
export function orderReviewFlow(t: UiStrings): UiStep[] {
  return [
    { kind: 'narrate', text: t.taskOrderReview },
    { kind: 'wait', ms: 1400, label: t.taskOrderReview },
    { kind: 'pauseForUser', text: t.taskOrderReview },
  ];
}
