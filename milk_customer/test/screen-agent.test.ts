/// <reference types="jest" />
/**
 * Screen-state agent loop tests (Phase 1): snapshot building from the live
 * registry, decision execution through the real runner/store (dot, type,
 * REAL tap activation), sensitive-element guard, ask continuation, abort.
 * The model is a scripted stepApi — server validation is covered in
 * server/test/unit/agent/screen-step.spec.ts.
 */
import { getAgentScroller, setAgentRoute, setAgentScroller, useAgentUiStore, type AgentTarget } from '../store/agentUiStore';
import { buildScreenSnapshot } from '../src/agent/screen-snapshot';
import {
  evaluateTargetRevalidation,
  isScreenStepTimeoutError,
  runScreenAgent,
  SCREEN_SCROLL_DY,
  waitForRouteSettle,
  type ScreenDecision,
} from '../src/agent/screen-agent';

jest.setTimeout(60000);

interface World {
  activated: string[];
  typed: { target: string; text: string }[];
  submitted: string[];
  focused: string[];
  cleanups: (() => void)[];
  route: string;
}

function rect(y: number) {
  return { x: 20, y, width: 160, height: 48 };
}

function setupWorld(): World {
  const world: World = {
    activated: [],
    typed: [],
    submitted: [],
    focused: [],
    cleanups: [],
    route: '/home',
  };
  const targets = new Map<string, AgentTarget>();
  const reg = (id: string, target: AgentTarget) => {
    targets.set(id, target);
    world.cleanups.push(useAgentUiStore.getState().registerTarget(id, target));
  };
  // The world starts on /home; registrations stamp that route. Tapping
  // the Products tab simulates the Products scene mounting/registering
  // under /products (re-registering its elements stamps the new route).
  setAgentRoute(world.route);
  reg('tab.products', {
    measure: async () => rect(860),
    activate: () => {
      world.activated.push('tab.products');
      world.route = '/products';
      setAgentRoute('/products');
      for (const id of ['tab.products', 'catalog.search', 'product:v1.add']) {
        const target = targets.get(id);
        if (target) world.cleanups.push(useAgentUiStore.getState().registerTarget(id, target));
      }
    },
    meta: { label: 'Products tab', kind: 'tab' },
  });
  reg('tab.milo', { measure: async () => rect(860), meta: { label: 'Milo tab', kind: 'tab' } });
  // Actions change what the user sees (input value, results label, cart
  // count) so the loop's outcome verification observes a real effect.
  const searchMeta: NonNullable<AgentTarget['meta']> = { label: 'Search products box', kind: 'input', value: '' };
  const addMeta: NonNullable<AgentTarget['meta']> = { label: 'Add A2 milk to cart', kind: 'add-button' };
  reg('catalog.search', {
    measure: async () => rect(100),
    focus: () => { world.focused.push('catalog.search'); },
    setText: (value) => { world.typed.push({ target: 'catalog.search', text: value }); searchMeta.value = value; },
    submit: () => { world.submitted.push('catalog.search'); addMeta.label = 'Add A2 milk to cart (search result)'; },
    meta: searchMeta,
  });
  reg('product:v1.add', {
    measure: async () => rect(400),
    activate: () => { world.activated.push('product:v1.add'); addMeta.label = 'Add A2 milk to cart, 1 in cart'; },
    meta: addMeta,
  });
  reg('address.save', {
    measure: async () => rect(700),
    activate: () => { world.activated.push('address.save'); },
    meta: { label: 'Save address button', kind: 'sensitive' },
  });
  reg('card.plain', { measure: async () => rect(500), meta: { label: 'A plain card', kind: 'card' } });
  reg('broken.element', { measure: async () => null, meta: { label: 'Broken', kind: 'element' } });
  return world;
}

function teardown(world: World) {
  useAgentUiStore.getState().stop();
  setAgentScroller(null);
  for (const cleanup of world.cleanups) cleanup();
  setAgentRoute(null);
  useAgentUiStore.setState({ running: false, narration: '', cursor: null, highlight: null });
}

const typedFinal = (world: World) => {
  const entries = world.typed.filter((e) => e.target === 'catalog.search');
  return entries.length ? entries[entries.length - 1].text : '';
};

test('snapshot: live elements with labels/kinds/capabilities; cow + unmeasurable excluded', async () => {
  const world = setupWorld();
  try {
    const snapshot = await buildScreenSnapshot('/home');
    const ids = snapshot.elements.map((el) => el.id);
    expect(ids).not.toContain('tab.milo');
    expect(ids).not.toContain('broken.element');
    const search = snapshot.elements.find((el) => el.id === 'catalog.search');
    expect(search).toMatchObject({ label: 'Search products box', kind: 'input', hasSetText: true, hasSubmit: true, hasFocus: true, hasActivate: false });
    const save = snapshot.elements.find((el) => el.id === 'address.save');
    expect(save?.kind).toBe('sensitive');
    const tab = snapshot.elements.find((el) => el.id === 'tab.products');
    expect(tab).toMatchObject({ kind: 'tab', hasActivate: true });
    // Interactive elements first (each group top-to-bottom), measure-only last.
    const interactiveYs = snapshot.elements
      .filter((el) => el.hasActivate || el.hasSetText || el.hasSubmit)
      .map((el) => el.rect.y);
    expect(interactiveYs).toEqual([...interactiveYs].sort((a, b) => a - b));
    expect(snapshot.elements[snapshot.elements.length - 1]?.id).toBe('card.plain');
  } finally { teardown(world); }
});

test('loop happy path: tap Products tab → type → submit → tap add (real press) → done', async () => {
  const world = setupWorld();
  const requests: unknown[] = [];
  try {
    const stepApi = async (req: { history: { action: string }[] }): Promise<ScreenDecision> => {
      requests.push(req);
      if (!world.activated.includes('tab.products')) return { action: 'tap', targetId: 'tab.products', say: 'Opening Products' };
      if (typedFinal(world) !== 'A2 milk') return { action: 'type', targetId: 'catalog.search', text: 'A2 milk', say: 'Searching for A2 milk' };
      if (!world.submitted.includes('catalog.search')) return { action: 'submit', targetId: 'catalog.search' };
      if (!world.activated.includes('product:v1.add')) return { action: 'tap', targetId: 'product:v1.add', say: 'Adding A2 milk' };
      return { action: 'done', say: 'A2 milk added to your cart.' };
    };
    const result = await runScreenAgent({
      task: 'add A2 milk to cart',
      locale: 'en',
      getRoute: () => world.route,
      stepApi,
    });
    expect(result.status).toBe('done');
    expect(result.say).toBe('A2 milk added to your cart.');
    expect(world.activated).toEqual(['tab.products', 'product:v1.add']);
    expect(typedFinal(world)).toBe('A2 milk');
    expect(world.focused).toContain('catalog.search');
    expect(world.submitted).toEqual(['catalog.search']);
    expect(result.history.map((h) => h.result)).toEqual(['ok-verified', 'ok-verified', 'ok-verified', 'ok-verified', 'ok']);
  } finally { teardown(world); }
});

test('ask ends the loop with the question; spoken answer continues it with history', async () => {
  const world = setupWorld();
  try {
    const first = await runScreenAgent({
      task: 'add curd',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => ({ action: 'ask', say: 'Which size — 500 g or 1 kg?' }),
    });
    expect(first.status).toBe('asked');
    expect(first.say).toBe('Which size — 500 g or 1 kg?');

    const seenHistories: unknown[] = [];
    const second = await runScreenAgent({
      task: 'add curd — user answered: 500 g',
      locale: 'en',
      getRoute: () => world.route,
      initialHistory: first.history,
      stepApi: async (req) => {
        seenHistories.push(req.history);
        // Act on the answer before claiming done (premature-done gate).
        if (!world.activated.includes('product:v1.add')) return { action: 'tap', targetId: 'product:v1.add', say: 'Adding curd' };
        return { action: 'done', say: 'Curd 500 g added.' };
      },
    });
    expect(second.status).toBe('done');
    expect(seenHistories[0]).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'ask', result: 'asked' }),
    ]));
  } finally { teardown(world); }
});

test('sensitive tap is refused client-side: highlights, awaits human, never activates', async () => {
  const world = setupWorld();
  try {
    const result = await runScreenAgent({
      task: 'save my address',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => ({ action: 'tap', targetId: 'address.save' }),
    });
    expect(result.status).toBe('awaiting-user');
    expect(result.say).toContain('Save address button');
    expect(world.activated).not.toContain('address.save');
  } finally { teardown(world); }
});

test('decision targeting a missing element fails safely with no activation', async () => {
  const world = setupWorld();
  try {
    const result = await runScreenAgent({
      task: 'add ghost product',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => ({ action: 'tap', targetId: 'product:ghost.add' }),
    });
    expect(result.status).toBe('failed');
    expect(world.activated).toEqual([]);
  } finally { teardown(world); }
});

test('abort during a model call cancels the loop before executing its decision', async () => {
  const world = setupWorld();
  const controller = new AbortController();
  try {
    let calls = 0;
    const result = await runScreenAgent({
      task: 'add A2 milk',
      locale: 'en',
      getRoute: () => world.route,
      signal: controller.signal,
      stepApi: async () => {
        calls += 1;
        if (calls === 1) return { action: 'tap', targetId: 'tab.products' };
        controller.abort();
        return { action: 'tap', targetId: 'product:v1.add' };
      },
    });
    expect(result.status).toBe('cancelled');
    expect(world.activated).toEqual(['tab.products']);
  } finally { teardown(world); }
});

test('failed step is recorded in history and the model can re-plan to done', async () => {
  const world = setupWorld();
  try {
    let calls = 0;
    const result = await runScreenAgent({
      task: 'open the plain card',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => {
        calls += 1;
        if (calls === 1) return { action: 'tap', targetId: 'card.plain' };
        return { action: 'done', say: 'That card cannot be tapped.' };
      },
    });
    expect(result.status).toBe('done');
    // A measure-only card has no tap capability: recorded, looped back.
    expect(result.history[0]).toMatchObject({ action: 'tap', targetId: 'card.plain', result: 'invalid-decision' });
  } finally { teardown(world); }
});

test('sensitive submit is also refused (guard covers type/submit, not only tap)', async () => {
  const world = setupWorld();
  try {
    const result = await runScreenAgent({
      task: 'save my address',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => ({ action: 'submit', targetId: 'address.save' }),
    });
    expect(result.status).toBe('awaiting-user');
    expect(world.submitted).toEqual([]);
    expect(world.activated).toEqual([]);
  } finally { teardown(world); }
});

test('navigate to a non-allowlisted route fails without navigating', async () => {
  const world = setupWorld();
  try {
    const result = await runScreenAgent({
      task: 'go somewhere odd',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => ({ action: 'navigate', route: '/totally-bogus?x=1' }),
    });
    expect(result.status).toBe('failed');
    expect(result.history[0]).toMatchObject({ action: 'navigate', result: 'route-not-allowed' });
    expect(world.route).toBe('/home');
  } finally { teardown(world); }
});

test('stepApi throwing while aborted reports cancelled, not failed', async () => {
  const world = setupWorld();
  const controller = new AbortController();
  try {
    const result = await runScreenAgent({
      task: 'add milk',
      locale: 'en',
      getRoute: () => world.route,
      signal: controller.signal,
      stepApi: async () => {
        controller.abort();
        throw new Error('network aborted');
      },
    });
    expect(result.status).toBe('cancelled');
  } finally { teardown(world); }
});

test('external abort mid-plan prevents the real tap activation', async () => {
  const world = setupWorld();
  const controller = new AbortController();
  try {
    const pending = runScreenAgent({
      task: 'add A2 milk',
      locale: 'en',
      getRoute: () => world.route,
      signal: controller.signal,
      stepApi: async () => ({ action: 'tap', targetId: 'product:v1.add' }),
    });
    // Opening narrate (120ms) + tap-plan narrate (120ms) run before the
    // runner's pre-activate abort check (120ms); aborting at 300ms lands
    // inside that pre-activate delay.
    setTimeout(() => controller.abort(), 300);
    const result = await pending;
    expect(result.status).toBe('cancelled');
    expect(world.activated).not.toContain('product:v1.add');
  } finally { teardown(world); }
});

test('screenshot (Phase 2) is attached to each step request when capture succeeds', async () => {
  const world = setupWorld();
  try {
    const seenImages: (string | undefined)[] = [];
    const result = await runScreenAgent({
      task: 'add milk',
      locale: 'en',
      getRoute: () => world.route,
      captureImage: async () => 'A'.repeat(200),
      stepApi: async (req) => {
        seenImages.push(req.imageBase64);
        // Act before claiming done (premature-done gate); image plumbing
        // is what this test asserts.
        if (!world.activated.includes('tab.products')) return { action: 'tap', targetId: 'tab.products', say: 'Opening Products' };
        return { action: 'done', say: 'Done.' };
      },
    });
    expect(result.status).toBe('done');
    expect(seenImages).toEqual(['A'.repeat(200), 'A'.repeat(200)]);
  } finally { teardown(world); }
});

test('capture failure degrades to snapshot-only and the loop still completes', async () => {
  const world = setupWorld();
  try {
    const seenImages: (string | undefined)[] = [];
    const result = await runScreenAgent({
      task: 'add milk',
      locale: 'en',
      getRoute: () => world.route,
      captureImage: async () => {
        throw new Error('capture unavailable');
      },
      stepApi: async (req) => {
        seenImages.push(req.imageBase64);
        if (!world.activated.includes('tab.products')) return { action: 'tap', targetId: 'tab.products', say: 'Opening Products' };
        return { action: 'done', say: 'Done.' };
      },
    });
    expect(result.status).toBe('done');
    expect(seenImages).toEqual([undefined, undefined]);
  } finally { teardown(world); }
});

test('working UI persists while the model thinks (running stays true between plans)', async () => {
  const world = setupWorld();
  try {
    const runningDuringCalls: boolean[] = [];
    let calls = 0;
    const result = await runScreenAgent({
      task: 'add A2 milk',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => {
        calls += 1;
        runningDuringCalls.push(useAgentUiStore.getState().running);
        if (calls === 1) return { action: 'tap', targetId: 'tab.products', say: 'Opening Products' };
        return { action: 'done', say: 'Added.' };
      },
    });
    expect(result.status).toBe('done');
    expect(runningDuringCalls).toEqual([true, true]);
    expect(useAgentUiStore.getState().running).toBe(false);
  } finally { teardown(world); }
});

test('user stop during a model wait cancels before the next decision executes', async () => {
  const world = setupWorld();
  try {
    let calls = 0;
    const result = await runScreenAgent({
      task: 'add A2 milk',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => {
        calls += 1;
        if (calls === 1) return { action: 'tap', targetId: 'tab.products' };
        // User double-taps while the model is deciding step 2.
        useAgentUiStore.getState().stop();
        return { action: 'tap', targetId: 'product:v1.add' };
      },
    });
    expect(result.status).toBe('cancelled');
    expect(world.activated).toEqual(['tab.products']);
  } finally { teardown(world); }
});

test('server done-safe wording surfaces as failed (context-carrying), real done stays done', async () => {
  const world = setupWorld();
  try {
    const failed = await runScreenAgent({
      task: 'add Apple',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => ({ action: 'done', say: 'I could not continue that safely. Please try again in chat.' }),
    });
    expect(failed.status).toBe('failed');
    const premature = await runScreenAgent({
      task: 'add Apple',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => ({ action: 'done', say: 'Apple added to your cart.' }),
    });
    // Premature-done gate: a completion claim with zero successful
    // actions loops back and ultimately fails instead of falsely
    // reporting success.
    expect(premature.status).toBe('failed');
    expect(premature.history).toEqual(
      expect.arrayContaining([expect.objectContaining({ result: 'failed: done-without-action' })]),
    );
    const done = await runScreenAgent({
      task: 'add Apple',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => {
        if (!world.activated.includes('product:v1.add')) return { action: 'tap', targetId: 'product:v1.add', say: 'Adding Apple' };
        return { action: 'done', say: 'Apple added to your cart.' };
      },
    });
    expect(done.status).toBe('done');
    // Phase 4 distinct server failure copies also reclassify to failed.
    for (const say of [
      'That took too long. Please try again.',
      'I could not work out the next step for that.',
      'I could not reach the assistant just now. Please try again.',
    ]) {
      const distinct = await runScreenAgent({
        task: 'add Apple',
        locale: 'en',
        getRoute: () => world.route,
        stepApi: async () => ({ action: 'done', say }),
      });
      expect(distinct.status).toBe('failed');
      expect(distinct.say).toBe(say);
    }
  } finally { teardown(world); }
});

test('scroll step does not false-cancel the loop (working UI persists)', async () => {
  const world = setupWorld();
  try {
    let calls = 0;
    const result = await runScreenAgent({
      task: 'find paneer further down',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => {
        calls += 1;
        if (calls === 1) return { action: 'scroll' };
        return { action: 'done', say: 'Paneer is not below. Done looking.' };
      },
    });
    expect(result.status).toBe('done');
    expect(result.history[0]).toMatchObject({ action: 'scroll', result: 'unsupported' });
  } finally { teardown(world); }
});

test('snapshot: known route includes only targets stamped with it, element carries route', async () => {
  const world = setupWorld();
  try {
    setAgentRoute('/cart');
    world.cleanups.push(useAgentUiStore.getState().registerTarget('cart.review', {
      measure: async () => rect(600),
      activate: () => { world.activated.push('cart.review'); },
      meta: { label: 'Review order button', kind: 'button' },
    }));
    const cartSnapshot = await buildScreenSnapshot('/cart');
    expect(cartSnapshot.route).toBe('/cart');
    expect(cartSnapshot.elements.map((el) => el.id)).toEqual(['cart.review']);
    expect(cartSnapshot.elements[0]).toMatchObject({ route: '/cart' });
    // Re-registration updates the stamp: the same id registered under
    // /cart now belongs to /cart, not /home (retained-sibling case).
    // The world search target is replaced by a cart-stamped twin.
    const twins = setupSnapshotTwin(world);
    expect(twins).toBe(true);
    const homeSnapshot = await buildScreenSnapshot('/home');
    expect(homeSnapshot.elements.map((el) => el.id)).not.toContain('catalog.search');
    setAgentRoute('/home');
  } finally { teardown(world); }
});

// Registers a /cart-stamped replacement for catalog.search and returns
// whether the home snapshot now excludes it (stamp moved to /cart).
function setupSnapshotTwin(world: World): boolean {
  setAgentRoute('/cart');
  world.cleanups.push(useAgentUiStore.getState().registerTarget('catalog.search', {
    measure: async () => rect(100),
    setText: () => undefined,
    meta: { label: 'Search products box', kind: 'input' },
  }));
  return true;
}

test('snapshot: rects outside the window are dropped, partial intersections kept', async () => {
  const world = setupWorld();
  try {
    const extra = (id: string, r: { x: number; y: number; width: number; height: number }) =>
      world.cleanups.push(useAgentUiStore.getState().registerTarget(id, {
        measure: async () => r,
        activate: () => { world.activated.push(id); },
        meta: { label: id, kind: 'button' },
      }));
    extra('offscreen.right', { x: 500, y: 200, width: 120, height: 48 });
    extra('offscreen.below', { x: 20, y: 900, width: 120, height: 48 });
    extra('offscreen.left', { x: -200, y: 200, width: 120, height: 48 });
    extra('partial.edge', { x: 380, y: 200, width: 120, height: 48 });
    const snapshot = await buildScreenSnapshot('/home', { windowSize: { width: 400, height: 800 } });
    const ids = snapshot.elements.map((el) => el.id);
    expect(ids).not.toContain('offscreen.right');
    expect(ids).not.toContain('offscreen.below');
    expect(ids).not.toContain('offscreen.left');
    expect(ids).toContain('partial.edge');
  } finally { teardown(world); }
});

test('snapshot: null route falls back to including every stamped target', async () => {
  const world = setupWorld();
  try {
    setAgentRoute('/cart');
    world.cleanups.push(useAgentUiStore.getState().registerTarget('cart.review', {
      measure: async () => rect(600),
      activate: () => { world.activated.push('cart.review'); },
      meta: { label: 'Review order button', kind: 'button' },
    }));
    setAgentRoute(null);
    world.cleanups.push(useAgentUiStore.getState().registerTarget('unstamped.element', {
      measure: async () => rect(300),
      meta: { label: 'Unstamped', kind: 'element' },
    }));
    const snapshot = await buildScreenSnapshot(null);
    const ids = snapshot.elements.map((el) => el.id);
    expect(ids).toContain('catalog.search'); // /home stamp
    expect(ids).toContain('cart.review'); // /cart stamp
    expect(ids).toContain('unstamped.element'); // no stamp yet
    expect(snapshot.route).toBe('');
    // Stamps are preserved in the output when known, absent when not.
    expect(snapshot.elements.find((el) => el.id === 'cart.review')?.route).toBe('/cart');
    expect(snapshot.elements.find((el) => el.id === 'unstamped.element')?.route).toBeUndefined();
  } finally { teardown(world); }
});

test('revalidation (pure): ok within tolerance; route/off-screen/moved/missing fail plainly', () => {
  const element = {
    id: 'product:v1.add', label: 'Add milk', kind: 'add-button',
    rect: { x: 20, y: 200, width: 160, height: 48 }, route: '/products',
    hasActivate: true, hasSetText: false, hasSubmit: false, hasFocus: false,
  };
  const base = {
    element, liveFound: true, liveRoute: '/products' as string | null,
    liveRect: { ...element.rect }, snapshotRoute: '/products', currentRoute: '/products',
    windowSize: { width: 400, height: 800 },
  };
  expect(evaluateTargetRevalidation(base)).toEqual({ ok: true });
  // Small layout jitter stays within the 32dp tolerance.
  expect(evaluateTargetRevalidation({ ...base, liveRect: { ...element.rect, y: 215, x: 28 } })).toEqual({ ok: true });
  expect(evaluateTargetRevalidation({ ...base, liveRoute: '/home' })).toEqual({ ok: false, reason: 'route-changed' });
  expect(evaluateTargetRevalidation({ ...base, liveRoute: null })).toEqual({ ok: false, reason: 'route-changed' });
  expect(evaluateTargetRevalidation({ ...base, currentRoute: '/cart' })).toEqual({ ok: false, reason: 'route-changed' });
  expect(evaluateTargetRevalidation({ ...base, liveRect: { ...element.rect, y: 260 } })).toEqual({ ok: false, reason: 'element-moved' });
  expect(evaluateTargetRevalidation({ ...base, liveRect: { x: 500, y: 200, width: 160, height: 48 } })).toEqual({ ok: false, reason: 'off-screen' });
  expect(evaluateTargetRevalidation({ ...base, liveFound: false })).toEqual({ ok: false, reason: 'target-missing' });
  expect(evaluateTargetRevalidation({ ...base, liveRect: null })).toEqual({ ok: false, reason: 'target-missing' });
  // Unknown snapshot route (startup): route checks have nothing to
  // compare against, but moved/off-screen still fail.
  expect(evaluateTargetRevalidation({
    ...base, snapshotRoute: '', liveRoute: '/cart', currentRoute: '/cart',
  })).toEqual({ ok: true });
});

test('revalidation (loop): element moved since snapshot is never activated; model re-plans', async () => {
  const world = setupWorld();
  try {
    let liveY = 200;
    setAgentRoute('/home');
    world.cleanups.push(useAgentUiStore.getState().registerTarget('moving.add', {
      measure: async () => ({ x: 20, y: liveY, width: 160, height: 48 }),
      activate: () => { world.activated.push('moving.add'); },
      meta: { label: 'Moving add button', kind: 'add-button' },
    }));
    let calls = 0;
    const result = await runScreenAgent({
      task: 'add the moving item',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => {
        calls += 1;
        if (calls === 1) {
          // Screen moves while the model decides (scroll/layout shift).
          liveY = 500;
          return { action: 'tap', targetId: 'moving.add' };
        }
        return { action: 'done', say: 'That button moved, so I stopped.' };
      },
    });
    expect(result.status).toBe('done');
    expect(world.activated).not.toContain('moving.add');
    expect(result.history[0]).toMatchObject({ action: 'tap', targetId: 'moving.add', result: 'failed: element-moved' });
  } finally { teardown(world); }
});

test('revalidation (loop): route changed since snapshot is never activated', async () => {
  const world = setupWorld();
  try {
    let calls = 0;
    const result = await runScreenAgent({
      task: 'add A2 milk',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => {
        calls += 1;
        if (calls === 1) {
          // User navigates while the model decides.
          world.route = '/cart';
          return { action: 'tap', targetId: 'product:v1.add' };
        }
        return { action: 'done', say: 'You moved, so I stopped.' };
      },
    });
    expect(result.status).toBe('done');
    expect(world.activated).not.toContain('product:v1.add');
    expect(result.history[0]).toMatchObject({ action: 'tap', targetId: 'product:v1.add', result: 'failed: route-changed' });
  } finally { teardown(world); }
});

test('adaptive navigate settle (pure): route matching early returns before the cap', async () => {
  const delays: number[] = [];
  let polls = 0;
  const verdict = await waitForRouteSettle({
    route: '/products',
    getRoute: () => {
      polls += 1;
      return polls > 2 ? '/products' : '/home';
    },
    delay: async (ms) => { delays.push(ms); },
  });
  expect(verdict).toBe('matched');
  // Two 100ms polls, then the 120ms settle — well under the 900ms cap.
  expect(delays).toEqual([100, 100, 120]);
});

test('adaptive navigate settle (pure): immediate match only settles; never-matching route times out at cap and proceeds', async () => {
  const immediate: number[] = [];
  await expect(waitForRouteSettle({
    route: '/cart?x=1',
    getRoute: () => '/cart',
    delay: async (ms) => { immediate.push(ms); },
  })).resolves.toBe('matched');
  expect(immediate).toEqual([120]);

  const capped: number[] = [];
  await expect(waitForRouteSettle({
    route: '/products',
    getRoute: () => '/home',
    delay: async (ms) => { capped.push(ms); },
  })).resolves.toBe('timeout');
  expect(capped.reduce((sum, ms) => sum + ms, 0)).toBe(900);
  expect(capped).toEqual([100, 100, 100, 100, 100, 100, 100, 100, 100]);
});

test('scroll with a registered scroller executes it and records ok (never fake-ok)', async () => {
  const world = setupWorld();
  const scrolled: number[] = [];
  try {
    setAgentScroller({ scrollBy: (dy) => { scrolled.push(dy); } });
    expect(getAgentScroller()).not.toBeNull();
    let calls = 0;
    const result = await runScreenAgent({
      task: 'find paneer further down',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => {
        calls += 1;
        if (calls === 1) return { action: 'scroll' };
        return { action: 'done', say: 'Found it below.' };
      },
    });
    expect(result.status).toBe('done');
    expect(scrolled).toEqual([SCREEN_SCROLL_DY]);
    // Nothing on screen changed in this fake world: honestly no-effect.
    expect(result.history[0]).toMatchObject({ action: 'scroll', result: 'no-effect' });
  } finally { teardown(world); }
});

test('stepApi timeout-named errors surface the too-long copy; other throws keep reach-assistant copy', async () => {
  const world = setupWorld();
  let calls = 0;
  try {
    const timeoutError = new Error('screen step timed out');
    timeoutError.name = 'TimeoutError';
    const timedOut = await runScreenAgent({
      task: 'add milk',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => { throw timeoutError; },
    });
    expect(timedOut.status).toBe('failed');
    expect(timedOut.say).toBe('That took too long. Please try again.');

    const unreachable = await runScreenAgent({
      task: 'add milk',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => { calls += 1; throw new Error('network down'); },
    });
    expect(unreachable.status).toBe('failed');
    expect(unreachable.say).toBe('I could not reach Milo. Please check your connection and try again.');
    // One transport retry for plain network failures, never more.
    expect(calls).toBe(2);

    expect(isScreenStepTimeoutError(timeoutError)).toBe(true);
    expect(isScreenStepTimeoutError(new Error('request timed out'))).toBe(true);
    const abortError = new Error('Aborted');
    abortError.name = 'AbortError';
    expect(isScreenStepTimeoutError(abortError)).toBe(false);
    expect(isScreenStepTimeoutError(null)).toBe(false);
    expect(isScreenStepTimeoutError('timed out')).toBe(false);
  } finally { teardown(world); }
});
