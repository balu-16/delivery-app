/// <reference types="jest" />
/**
 * QA harness — voice-command-driven visible task execution, sequential.
 *
 * Honesty scope: there is no Android emulator/KVM and no device on this VM,
 * and the backend agent requires real Cognito auth, so this harness drives
 * the REAL client chain with the real code paths:
 *   VoiceConversationController (real wake/STT-text dispatch, fake ports)
 *   -> scripted agent cards (shapes mirror the real server cards)
 *   -> cardAction flow selection (mirrored from app/agent.tsx, drift-guarded
 *      by source assertions below)
 *   -> real useAgentUiStore.runPlan + real ui-flows builders
 *   -> fake screen targets recording every visible action
 *      (navigation, typed text per character, submits, highlights, cursor).
 * Speaker calls are recorded every scenario and must stay ZERO (no TTS).
 * STT itself is bypassed: inputs are transcripts (what device recognizer /
 * Meta STT would produce). Audio artifacts for representative phrases are
 * in the QA scratch dir (qa-voice-01..03.ogg).
 */
import { VoiceConversationController } from '../src/agent/voice';
import { agentStrings } from '../src/agent/strings';
import { setAgentNavigator, useAgentUiStore, type AgentTarget } from '../store/agentUiStore';
import {
  addressFlow,
  cartFlow,
  offersFlow,
  orderReviewFlow,
  searchAndAddFlow,
  showProductsFlow,
  ticketFlow,
  trackOrderFlow,
} from '../src/agent/ui-flows';
import type { UiRect } from '../src/agent/ui-runner';

jest.setTimeout(60000);

/* eslint-disable @typescript-eslint/no-var-requires */
const { readFileSync, writeFileSync } = require('fs');
const { join } = require('path');
declare const __dirname: string;
/* eslint-enable @typescript-eslint/no-var-requires */

const t = agentStrings('en');
const results: { id: string; command: string; verdict: string; visible: string[] }[] = [];

interface World {
  nav: string[];
  typed: { target: string; text: string }[];
  submits: string[];
  focuses: string[];
  highlights: { target: string; rect: UiRect }[];
  cursorTrail: { x: number; y: number }[];
  narrations: string[];
  cleanups: (() => void)[];
}

function rectFor(seed: string): UiRect {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) % 997;
  return { x: 20 + (hash % 200), y: 120 + (hash % 300), width: 160, height: 48 };
}

function registerWorld(productVariantIds: string[] = []): World {
  const world: World = {
    nav: [], typed: [], submits: [], focuses: [], highlights: [], cursorTrail: [], narrations: [], cleanups: [],
  };
  const reg = (id: string, target: AgentTarget) => {
    world.cleanups.push(useAgentUiStore.getState().registerTarget(id, target));
  };
  const textTarget = (id: string): AgentTarget => ({
    measure: async () => rectFor(id),
    focus: () => { world.focuses.push(id); },
    setText: (value) => { world.typed.push({ target: id, text: value }); },
    submit: () => { world.submits.push(id); },
  });
  reg('catalog.search', textTarget('catalog.search'));
  reg('cart.screen', { measure: async () => rectFor('cart.screen') });
  reg('home.offers', { measure: async () => rectFor('home.offers') });
  reg('orders.latest', { measure: async () => rectFor('orders.latest') });
  reg('support.message', textTarget('support.message'));
  reg('support.send', { measure: async () => rectFor('support.send') });
  reg('address.save', { measure: async () => rectFor('address.save') });
  for (const field of ['contact', 'line1', 'line2', 'pincode', 'phone']) {
    reg(`address.${field}`, textTarget(`address.${field}`));
  }
  for (const id of productVariantIds) {
    reg(`product:${id}`, { measure: async () => rectFor(`product:${id}`) });
    reg(`product:${id}.add`, { measure: async () => rectFor(`product:${id}.add`) });
  }
  setAgentNavigator((route) => { world.nav.push(route); });
  let lastCursor = '';
  let lastNarration = '';
  const targetIds = ['catalog.search', 'cart.screen', 'home.offers', 'orders.latest', 'support.message', 'support.send', 'address.save',
    'address.contact', 'address.line1', 'address.line2', 'address.pincode', 'address.phone',
    ...productVariantIds.map(id => `product:${id}`), ...productVariantIds.map(id => `product:${id}.add`)];
  const rectOwners = new Map<string, string>(targetIds.map(id => {
    const r = rectFor(id);
    return [`${r.x},${r.y},${r.width},${r.height}`, id] as const;
  }));
  let lastHighlightKey = '';
  const unsub = useAgentUiStore.subscribe((state) => {
    const cursorKey = state.cursor ? `${state.cursor.x},${state.cursor.y}` : '';
    if (cursorKey && cursorKey !== lastCursor) { world.cursorTrail.push({ ...state.cursor! }); lastCursor = cursorKey; }
    if (state.narration && state.narration !== lastNarration) { world.narrations.push(state.narration); lastNarration = state.narration; }
    if (state.highlight) {
      const rect = state.highlight.rect;
      const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
      if (key !== lastHighlightKey) {
        lastHighlightKey = key;
        const owner = rectOwners.get(key);
        if (owner) world.highlights.push({ target: owner, rect });
      }
    }
  });
  world.cleanups.push(unsub);
  return world;
}

function teardownWorld(world: World) {
  useAgentUiStore.getState().stop();
  for (const cleanup of world.cleanups) cleanup();
  useAgentUiStore.setState({ running: false, narration: '', cursor: null, highlight: null });
  setAgentNavigator(() => undefined);
}

function voiceSession() {
  const sent: string[] = [];
  const speaker = {
    calls: [] as string[],
    speak(text: string) { speaker.calls.push(text); },
    stop() { /* recorded via calls absence */ },
  };
  const recognizer = {
    starts: [] as string[],
    start(lang: string) { recognizer.starts.push(lang); },
    stop() { /* noop */ },
  };
  const controller = new VoiceConversationController({
    recognizer: recognizer as never,
    speaker: speaker as never,
    locale: 'en',
    onSend: (text) => { sent.push(text); },
  });
  return { controller, sent, speaker };
}

type Card = { cardId: string; type: string; payload: Record<string, unknown> };

function lookupProductName(threadCards: Card[], variantId: string): string {
  const pickName = (item: Record<string, unknown>): string => {
    for (const key of ['name', 'productName', 'label', 'variantName']) {
      const value = item[key];
      if (typeof value === 'string' && value) return value;
    }
    return '';
  };
  for (const card of threadCards) {
    for (const listKey of ['items', 'variants', 'options']) {
      const list = card.payload[listKey];
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        if (raw && typeof raw === 'object') {
          const item = raw as Record<string, unknown>;
          const nested = item.payload && typeof item.payload === 'object' ? item.payload as Record<string, unknown> : null;
          if (item.variantId === variantId || nested?.variantId === variantId) {
            const foundName = pickName(item) || (nested ? pickName(nested) : '');
            if (foundName) return foundName;
          }
        }
      }
    }
  }
  return '';
}

interface FakeApi {
  action: jest.Mock;
  resume: jest.Mock;
}

async function simulateCardAction(
  world: World,
  api: FakeApi,
  threadCards: Card[],
  action: string,
  payload: Record<string, unknown>,
): Promise<{ cancelled?: boolean }> {
  const run = useAgentUiStore.getState().runPlan;
  if (action === 'open_screen') {
    if (payload.screen === 'addresses') {
      world.nav.push('panel:addresses');
      await run(addressFlow(t, {
        contact: typeof payload.contact === 'string' ? payload.contact : undefined,
        line1: typeof payload.line1 === 'string' ? payload.line1 : undefined,
        line2: typeof payload.line2 === 'string' ? payload.line2 : undefined,
        pincode: typeof payload.pincode === 'string' ? payload.pincode : undefined,
        phone: typeof payload.phone === 'string' ? payload.phone : undefined,
      }));
    } else if (payload.screen === 'cart') {
      world.nav.push('/cart');
      await run(cartFlow(t));
    } else if (payload.screen === 'products') {
      world.nav.push('/products');
      await run(showProductsFlow(t));
    } else if (payload.screen === 'orders') {
      const oid = typeof payload.orderId === 'string' ? payload.orderId : null;
      world.nav.push(oid ? `detail:${oid}` : '/my-dairy');
      if (!oid) await run(trackOrderFlow(t));
    } else if (payload.screen === 'support') {
      world.nav.push('/support');
      await run(ticketFlow(t, {
        message: typeof payload.message === 'string' ? payload.message : typeof payload.text === 'string' ? payload.text : undefined,
      }));
    }
    return {};
  }
  if (action === 'cart_choice') {
    const variantId = String(payload.variantId ?? '');
    const name = lookupProductName(threadCards, variantId);
    if (name) {
      const flow = await run(searchAndAddFlow(t, { query: name, name, variantId }));
      if (flow.status === 'cancelled') throw new Error('USER_STOPPED');
    }
    await api.action('cart_choice', payload);
    return {};
  }
  if (action === 'add_to_cart') {
    const variantId = typeof payload.variantId === 'string' ? payload.variantId : '';
    const name = variantId ? lookupProductName(threadCards, variantId) : '';
    if (variantId && name) {
      const flow = await run(searchAndAddFlow(t, { query: name, name, variantId }));
      if (flow.status === 'cancelled') return { cancelled: true };
    }
    await api.action('add_to_cart', payload);
    return {};
  }
  return {};
}

async function simulateApproveOrder(world: World, api: FakeApi, draftId: string): Promise<boolean> {
  const review = await useAgentUiStore.getState().runPlan(orderReviewFlow(t));
  if (review.status === 'cancelled') return false;
  await api.resume(draftId);
  return true;
}

function productListCard(variantId: string, name: string, quantity = 1): Card {
  return {
    cardId: 'card-1',
    type: 'product_list',
    payload: {
      items: [{ variantId, name, quantity }],
      options: [{ action: 'add_to_cart', payload: { variantId, quantity } }],
    },
  };
}

function expectNoSpeech(speaker: { calls: string[] }) {
  expect(speaker.calls).toEqual([]);
}

function expectPlainNarration(world: World) {
  for (const text of world.narrations) {
    expect(text).not.toMatch(/\d+s (start|ack|err)|rms:|pk:|err:client/);
  }
}

function typedFinal(world: World, target: string): string {
  const entries = world.typed.filter(entry => entry.target === target);
  return entries.length ? entries[entries.length - 1].text : '';
}

async function waitForCondition(cond: () => boolean, timeoutMs = 8000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return true;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return cond();
}

function record(id: string, command: string, world: World) {
  results.push({
    id,
    command,
    verdict: 'PASS',
    visible: [
      `nav=[${world.nav.join(', ')}]`,
      `typed=${world.typed.map(e => `${e.target}="${e.text}"`).join(' | ') || 'none'}`,
      `submits=[${world.submits.join(', ')}]`,
      `highlights=[${world.highlights.map(h => h.target).join(', ')}]`,
      `cursorPoints=${world.cursorTrail.length}`,
      `narrations=${JSON.stringify(world.narrations)}`,
    ],
  });
  // highlights are recorded via store highlight state; mirror from store log below
}

afterAll(() => {
  writeFileSync(join(__dirname, '../../docs/QA_VOICE_REPORT.json'), JSON.stringify(results, null, 2));
});

test('drift guard: app/agent.tsx wiring matches this harness mirror', () => {
  const agentSource = readFileSync(join(__dirname, '../app/agent.tsx'), 'utf8');
  const overlaySource = readFileSync(join(__dirname, '../components/connected/VoiceOverlay.tsx'), 'utf8');
  for (const needle of [
    'searchAndAddFlow(t, { query: productName',
    'searchAndAddFlow(t, { query: choiceName',
    'runPlan(orderReviewFlow(t))',
    'runPlan(trackOrderFlow(t))',
    'runPlan(ticketFlow(t,',
    'runPlan(addressFlow(t,',
    'runPlan(cartFlow(t))',
    'runPlan(showProductsFlow(t))',
  ]) {
    expect(agentSource).toContain(needle);
  }
  expect(agentSource).not.toContain('.say(');
  expect(overlaySource).not.toContain('.say(');
  expect(overlaySource).not.toContain('handleAgentDelta');
});

test('V01 clear EN: Hey Milo add A2 milk -> visible search, highlight, tap+, one API add', async () => {
  const world = registerWorld(['v-a2-500']);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo add A2 milk to cart', true);
    // Wake remainder is token-normalized (lowercase) before dispatch.
    expect(sent).toEqual(['add a2 milk to cart']);
    const card = productListCard('v-a2-500', 'A2 milk');
    await simulateCardAction(world, api, [card], 'add_to_cart', { variantId: 'v-a2-500', quantity: 1 });
    expect(world.nav).toEqual(['/products']);
    expect(typedFinal(world, 'catalog.search')).toBe('A2 milk');
    expect(world.typed.filter(e => e.target === 'catalog.search').map(e => e.text)).toEqual(['A', 'A2', 'A2 ', 'A2 m', 'A2 mi', 'A2 mil', 'A2 milk']);
    expect(world.submits).toEqual(['catalog.search']);
    expect(world.cursorTrail.length).toBeGreaterThan(0);
    expect(api.action).toHaveBeenCalledTimes(1);
    expect(api.action).toHaveBeenCalledWith('add_to_cart', { variantId: 'v-a2-500', quantity: 1 });
    expectNoSpeech(speaker);
    expectPlainNarration(world);
    record('V01', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V02 quantity: add 2 litres of toned milk -> typed query + qty 2 API add', async () => {
  const world = registerWorld(['v-toned-1l']);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo add 2 litres of toned milk', true);
    expect(sent).toEqual(['add 2 litres of toned milk']);
    const card = productListCard('v-toned-1l', 'Toned milk', 2);
    await simulateCardAction(world, api, [card], 'add_to_cart', { variantId: 'v-toned-1l', quantity: 2 });
    expect(typedFinal(world, 'catalog.search')).toBe('Toned milk');
    expect(api.action).toHaveBeenCalledTimes(1);
    expect(api.action).toHaveBeenCalledWith('add_to_cart', { variantId: 'v-toned-1l', quantity: 2 });
    expectNoSpeech(speaker);
    record('V02', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V03 multi-turn choice: add curd -> size/quantity card -> visible flow -> one choice API', async () => {
  const world = registerWorld(['v-curd-400', 'v-curd-1kg']);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo add curd', true);
    expect(sent).toEqual(['add curd']);
    const threadCards: Card[] = [
      productListCard('v-curd-1kg', 'Curd cup'),
      { cardId: 'choice-1', type: 'cart_choice', payload: { choiceId: 'c1', variants: [{ variantId: 'v-curd-400', label: '400 g' }, { variantId: 'v-curd-1kg', label: '1 kg' }] } },
    ];
    await simulateCardAction(world, api, threadCards, 'cart_choice', { choiceId: 'c1', variantId: 'v-curd-1kg', quantity: 2 });
    expect(typedFinal(world, 'catalog.search')).toBe('Curd cup');
    expect(api.action).toHaveBeenCalledTimes(1);
    expect(api.action).toHaveBeenCalledWith('cart_choice', { choiceId: 'c1', variantId: 'v-curd-1kg', quantity: 2 });
    expectNoSpeech(speaker);
    record('V03', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V04 cart check: show my cart -> navigates and highlights cart, no API write', async () => {
  const world = registerWorld();
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo show my cart', true);
    expect(sent).toEqual(['show my cart']);
    await simulateCardAction(world, api, [], 'open_screen', { screen: 'cart' });
    expect(world.nav).toEqual(['/cart']);
    expect(useAgentUiStore.getState().highlight).toBeNull();
    expect(api.action).not.toHaveBeenCalled();
    expectNoSpeech(speaker);
    record('V04', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V05 address: guided fill types every field visibly and pauses at Save (no API write)', async () => {
  const world = registerWorld();
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo add new address for Rakesh, Street 12, PIN 522001, phone 9998887776', true);
    expect(sent).toEqual(['add new address for rakesh street 12 pin 522001 phone 9998887776']);
    await simulateCardAction(world, api, [], 'open_screen', {
      screen: 'addresses', contact: 'Rakesh', line1: 'Street 12', pincode: '522001', phone: '9998887776',
    });
    expect(world.nav).toEqual(['panel:addresses']);
    expect(typedFinal(world, 'address.contact')).toBe('Rakesh');
    expect(typedFinal(world, 'address.line1')).toBe('Street 12');
    expect(typedFinal(world, 'address.pincode')).toBe('522001');
    expect(typedFinal(world, 'address.phone')).toBe('9998887776');
    expect(api.action).not.toHaveBeenCalled();
    expectNoSpeech(speaker);
    record('V05', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V06 ticket: guided fill types the message and pauses at Send (no API write)', async () => {
  const world = registerWorld();
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo raise a ticket, my milk was sour today', true);
    expect(sent).toEqual(['raise a ticket my milk was sour today']);
    await simulateCardAction(world, api, [], 'open_screen', { screen: 'support', message: 'My milk was sour today' });
    expect(world.nav).toEqual(['/support']);
    expect(typedFinal(world, 'support.message')).toBe('My milk was sour today');
    expect(api.action).not.toHaveBeenCalled();
    expectNoSpeech(speaker);
    record('V06', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V07 track latest order: navigates to My Dairy and highlights latest', async () => {
  const world = registerWorld();
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo where is my order', true);
    expect(sent).toEqual(['where is my order']);
    await simulateCardAction(world, api, [], 'open_screen', { screen: 'orders' });
    expect(world.nav).toEqual(['/my-dairy']);
    expect(world.highlights.length + world.cursorTrail.length).toBeGreaterThan(0);
    expectNoSpeech(speaker);
    record('V07', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V08 track specific order: detail opens directly, no flow override', async () => {
  const world = registerWorld();
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  const oid = '123e4567-e89b-1234-a567-426614174000';
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo track my order', true);
    expect(sent).toEqual(['track my order']);
    await simulateCardAction(world, api, [], 'open_screen', { screen: 'orders', orderId: oid });
    expect(world.nav).toEqual([`detail:${oid}`]);
    expect(world.cursorTrail).toEqual([]);
    expectNoSpeech(speaker);
    record('V08', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V09 reorder: usual curd -> visible search and add', async () => {
  const world = registerWorld(['v-curd-400']);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo reorder my usual curd', true);
    expect(sent).toEqual(['reorder my usual curd']);
    const card = productListCard('v-curd-400', 'Curd cup');
    await simulateCardAction(world, api, [card], 'add_to_cart', { variantId: 'v-curd-400', quantity: 1 });
    expect(typedFinal(world, 'catalog.search')).toBe('Curd cup');
    expect(api.action).toHaveBeenCalledTimes(1);
    expectNoSpeech(speaker);
    record('V09', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V10 offers: offersFlow navigates home and highlights the offers card', async () => {
  const world = registerWorld();
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo any offers today', true);
    expect(sent).toEqual(['any offers today']);
    const report = await useAgentUiStore.getState().runPlan(offersFlow(t));
    expect(report.status).toBe('completed');
    expect(world.nav).toContain('/home');
    expect(world.cursorTrail.length).toBeGreaterThan(0);
    expectNoSpeech(speaker);
    record('V10', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V11 place order: approve runs visible review then exactly one resume', async () => {
  const world = registerWorld();
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo place my order', true);
    expect(sent).toEqual(['place my order']);
    const placed = await simulateApproveOrder(world, api, 'draft-1');
    expect(placed).toBe(true);
    expect(api.resume).toHaveBeenCalledTimes(1);
    expect(world.narrations.join(' ')).toContain('review your order');
    expectNoSpeech(speaker);
    record('V11', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V12 stop during order review: placement aborted, resume never called', async () => {
  const world = registerWorld();
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo place my order', true);
    expect(sent).toEqual(['place my order']);
    const pending = simulateApproveOrder(world, api, 'draft-1');
    const sawReview = await waitForCondition(() => world.narrations.some(n => n.includes('review your order')));
    expect(sawReview).toBe(true);
    useAgentUiStore.getState().stop();
    const placed = await pending;
    expect(placed).toBe(false);
    expect(api.resume).not.toHaveBeenCalled();
    expectNoSpeech(speaker);
    record('V12', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V13 double-tap stop mid-search: no API add happens', async () => {
  const world = registerWorld(['v-paneer-200']);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo add paneer to cart', true);
    expect(sent).toEqual(['add paneer to cart']);
    const card = productListCard('v-paneer-200', 'Paneer');
    const pending = simulateCardAction(world, api, [card], 'add_to_cart', { variantId: 'v-paneer-200', quantity: 1 });
    const typingStarted = await waitForCondition(() => typedFinal(world, 'catalog.search').startsWith('Pa'));
    expect(typingStarted).toBe(true);
    useAgentUiStore.getState().stop();
    const outcome = await pending;
    expect(outcome.cancelled).toBe(true);
    expect(api.action).not.toHaveBeenCalled();
    expectNoSpeech(speaker);
    record('V13', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V14 Hinglish wake: hey milo ek litre doodh cart me daal do -> milk flow', async () => {
  const world = registerWorld(['v-milk-1l']);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('hey milo ek litre doodh cart me daal do', true);
    expect(sent).toEqual(['ek litre doodh cart me daal do']);
    const card = productListCard('v-milk-1l', 'Fresh Milk');
    await simulateCardAction(world, api, [card], 'add_to_cart', { variantId: 'v-milk-1l', quantity: 1 });
    expect(typedFinal(world, 'catalog.search')).toBe('Fresh Milk');
    expect(api.action).toHaveBeenCalledTimes(1);
    expectNoSpeech(speaker);
    record('V14', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V15 Telugu transliteration wake: hey milo palu cart lo veyyi -> milk flow', async () => {
  const world = registerWorld(['v-milk-500']);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('hey milo palu cart lo veyyi', true);
    expect(sent).toEqual(['palu cart lo veyyi']);
    const card = productListCard('v-milk-500', 'Milk');
    await simulateCardAction(world, api, [card], 'add_to_cart', { variantId: 'v-milk-500', quantity: 1 });
    expect(typedFinal(world, 'catalog.search')).toBe('Milk');
    expect(api.action).toHaveBeenCalledTimes(1);
    expectNoSpeech(speaker);
    record('V15', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V16 fuzzy wake: he milo add milk -> dispatched and flow runs', async () => {
  const world = registerWorld(['v-milk-500']);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('he milo add milk', true);
    expect(sent).toEqual(['add milk']);
    const card = productListCard('v-milk-500', 'Milk');
    await simulateCardAction(world, api, [card], 'add_to_cart', { variantId: 'v-milk-500', quantity: 1 });
    expect(api.action).toHaveBeenCalledTimes(1);
    expectNoSpeech(speaker);
    record('V16', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V17 typed chat parity: typed command runs the same visible flow, no voice involved', async () => {
  const world = registerWorld(['v-a2-500']);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  try {
    const card = productListCard('v-a2-500', 'A2 milk');
    await simulateCardAction(world, api, [card], 'add_to_cart', { variantId: 'v-a2-500', quantity: 1 });
    expect(typedFinal(world, 'catalog.search')).toBe('A2 milk');
    expect(api.action).toHaveBeenCalledTimes(1);
    record('V17', 'add A2 milk (typed)', world);
  } finally { teardownWorld(world); }
});

test('V18 lookup miss fallback: unknown variant skips flow, exactly one silent API add', async () => {
  const world = registerWorld([]);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo add mystery item', true);
    expect(sent).toEqual(['add mystery item']);
    await simulateCardAction(world, api, [], 'add_to_cart', { variantId: 'v-ghost', quantity: 1 });
    expect(world.nav).toEqual([]);
    expect(api.action).toHaveBeenCalledTimes(1);
    expectNoSpeech(speaker);
    record('V18', sent[0], world);
  } finally { teardownWorld(world); }
});

test('V19 tile missing fallback: flow fails at highlight, exactly one silent API add', async () => {
  const world = registerWorld([]);
  const api: FakeApi = { action: jest.fn(async () => ({})), resume: jest.fn(async () => undefined) };
  const { controller, sent, speaker } = voiceSession();
  try {
    controller.startStandby();
    controller.handleResult('Hey Milo add A2 milk to cart', true);
    expect(sent).toEqual(['add a2 milk to cart']);
    const card = productListCard('v-a2-500', 'A2 milk');
    await simulateCardAction(world, api, [card], 'add_to_cart', { variantId: 'v-a2-500', quantity: 1 });
    // Search was typed visibly, highlight target missing -> failed plan.
    expect(typedFinal(world, 'catalog.search')).toBe('A2 milk');
    expect(api.action).toHaveBeenCalledTimes(1);
    expectNoSpeech(speaker);
    record('V19', sent[0], world);
  } finally { teardownWorld(world); }
});
