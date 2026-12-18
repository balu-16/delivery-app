/// <reference types="jest" />
/**
 * Screen-state agent loop tests (Phase 1): snapshot building from the live
 * registry, decision execution through the real runner/store (dot, type,
 * REAL tap activation), sensitive-element guard, ask continuation, abort.
 * The model is a scripted stepApi — server validation is covered in
 * server/test/unit/agent/screen-step.spec.ts.
 */
import { useAgentUiStore, type AgentTarget } from '../store/agentUiStore';
import { buildScreenSnapshot } from '../src/agent/screen-snapshot';
import { runScreenAgent, type ScreenDecision } from '../src/agent/screen-agent';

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
  const reg = (id: string, target: AgentTarget) => {
    world.cleanups.push(useAgentUiStore.getState().registerTarget(id, target));
  };
  reg('tab.products', {
    measure: async () => rect(860),
    activate: () => { world.activated.push('tab.products'); world.route = '/products'; },
    meta: { label: 'Products tab', kind: 'tab' },
  });
  reg('tab.milo', { measure: async () => rect(860), meta: { label: 'Milo tab', kind: 'tab' } });
  reg('catalog.search', {
    measure: async () => rect(100),
    focus: () => { world.focused.push('catalog.search'); },
    setText: (value) => { world.typed.push({ target: 'catalog.search', text: value }); },
    submit: () => { world.submitted.push('catalog.search'); },
    meta: { label: 'Search products box', kind: 'input' },
  });
  reg('product:v1.add', {
    measure: async () => rect(400),
    activate: () => { world.activated.push('product:v1.add'); },
    meta: { label: 'Add A2 milk to cart', kind: 'add-button' },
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
  for (const cleanup of world.cleanups) cleanup();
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
    expect(result.history.map((h) => h.result)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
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
    expect(result.history[0]).toMatchObject({ action: 'tap', targetId: 'card.plain', result: 'failed' });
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
    // Opening narrate (500ms) + tap-plan narrate (500ms) run before the
    // runner's pre-activate abort check; aborting at 900ms lands between.
    setTimeout(() => controller.abort(), 900);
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
        return { action: 'done', say: 'Done.' };
      },
    });
    expect(result.status).toBe('done');
    expect(seenImages).toEqual(['A'.repeat(200)]);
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
        return { action: 'done', say: 'Done.' };
      },
    });
    expect(result.status).toBe('done');
    expect(seenImages).toEqual([undefined]);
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
    const done = await runScreenAgent({
      task: 'add Apple',
      locale: 'en',
      getRoute: () => world.route,
      stepApi: async () => ({ action: 'done', say: 'Apple added to your cart.' }),
    });
    expect(done.status).toBe('done');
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
