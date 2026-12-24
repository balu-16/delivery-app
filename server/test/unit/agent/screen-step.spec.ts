import { BadRequestException } from '@nestjs/common';
import {
  ScreenStepService,
  screenStepAttemptRoles,
  validateDecision,
  type ScreenElementInput,
} from '../../../src/modules/agent/infrastructure/screen-step.js';
import type { ConfigService } from '../../../src/config/config.service.js';

const elements: ScreenElementInput[] = [
  {
    id: 'tab.products',
    label: 'Products tab',
    kind: 'tab',
    rect: { x: 110, y: 860, width: 70, height: 50 },
    hasActivate: true,
  },
  {
    id: 'catalog.search',
    label: 'Search products box',
    kind: 'input',
    rect: { x: 20, y: 300, width: 350, height: 48 },
    hasSetText: true,
    hasSubmit: true,
    hasFocus: true,
  },
  {
    id: 'address.save',
    label: 'Save address button',
    kind: 'sensitive',
    rect: { x: 20, y: 700, width: 350, height: 52 },
    hasActivate: true,
  },
  {
    id: 'orders:abc-123',
    label: 'Order · preparing',
    kind: 'card',
    rect: { x: 20, y: 400, width: 350, height: 90 },
  },
];

const stubConfig = { get: () => undefined } as unknown as ConfigService;

function serviceWith(replies: string[]) {
  const queue = [...replies];
  const model = {
    invoke: async () => ({ content: queue.shift() ?? '{"action":"done","say":"Done."}' }),
  };
  return new ScreenStepService(stubConfig, { model });
}

const input = {
  task: 'add A2 milk to cart',
  snapshot: { route: '/home', elements },
  history: [],
};

describe('validateDecision', () => {
  test('passes a well-formed tap through', () => {
    expect(
      validateDecision(
        { action: 'tap', targetId: 'tab.products', say: 'Opening Products' },
        elements,
      ),
    ).toEqual({
      action: 'tap',
      targetId: 'tab.products',
      say: 'Opening Products',
    });
  });

  test('unknown targetId degrades to a clarification ask, never a guessed tap', () => {
    const decision = validateDecision({ action: 'tap', targetId: 'product:nope' }, elements);
    expect(decision.action).toBe('ask');
    expect(decision.say).toBe('Which one would you like me to use?');
  });

  test('tapping a sensitive element converts to ask (human taps it)', () => {
    const decision = validateDecision({ action: 'tap', targetId: 'address.save' }, elements);
    expect(decision.action).toBe('ask');
    expect(decision.targetId).toBe('address.save');
    expect(decision.say).toContain('Save address');
  });

  test('type requires text and a settable element', () => {
    expect(
      validateDecision({ action: 'type', targetId: 'catalog.search', text: 'A2 milk' }, elements)
        .action,
    ).toBe('type');
    expect(
      validateDecision({ action: 'type', targetId: 'catalog.search', text: '  ' }, elements).action,
    ).toBe('ask');
    expect(
      validateDecision({ action: 'type', targetId: 'tab.products', text: 'x' }, elements).action,
    ).toBe('ask');
  });

  test('navigate routes are allow-listed (static + snapshot orders only)', () => {
    expect(validateDecision({ action: 'navigate', route: '/products' }, elements).action).toBe(
      'navigate',
    );
    expect(
      validateDecision({ action: 'navigate', route: '/orders/abc-123' }, elements).action,
    ).toBe('navigate');
    expect(
      validateDecision({ action: 'navigate', route: '/orders/unknown-9' }, elements).action,
    ).toBe('ask');
    expect(
      validateDecision({ action: 'navigate', route: 'https://evil.example' }, elements).action,
    ).toBe('ask');
    // Visible-flow rule: no jump-cutting straight to support/addresses.
    expect(validateDecision({ action: 'navigate', route: '/support' }, elements).action).toBe(
      'ask',
    );
    expect(validateDecision({ action: 'navigate', route: '/addresses' }, elements).action).toBe(
      'ask',
    );
  });

  test('null decisions degrade to done-safe; unknown actions ask for clarification', () => {
    const nullDecision = validateDecision(null, elements);
    expect(nullDecision.action).toBe('done');
    // Phase 4b: unparseable output carries its own plain copy.
    expect(nullDecision.say).toBe('I could not work out the next step for that.');
    expect(validateDecision({ action: 'explode' }, elements).action).toBe('ask');
    expect(validateDecision({}, elements).action).toBe('ask');
  });

  test('sensitive guard is case/whitespace-insensitive and wins over a plain duplicate', () => {
    const mixed: ScreenElementInput[] = [
      {
        id: 'address.save',
        label: 'Save address button',
        kind: 'button',
        rect: { x: 0, y: 0, width: 10, height: 10 },
        hasActivate: true,
      },
      {
        id: 'address.save',
        label: 'Save address button',
        kind: ' Sensitive ',
        rect: { x: 0, y: 0, width: 10, height: 10 },
        hasActivate: true,
      },
    ];
    const decision = validateDecision({ action: 'tap', targetId: 'address.save' }, mixed);
    expect(decision.action).toBe('ask');
  });

  test('ask question may arrive in text (prompt allows it) and becomes say', () => {
    const decision = validateDecision(
      { action: 'ask', text: 'Which size — 500 g or 1 kg?' },
      elements,
    );
    expect(decision).toEqual({ action: 'ask', say: 'Which size — 500 g or 1 kg?' });
  });

  test('tap/type/submit on an element stamped with another route rejects to ask', () => {
    const stamped: ScreenElementInput[] = [
      { ...elements[0]!, route: '/home' },
      { ...elements[1]!, route: '/cart' },
      { ...elements[2]!, route: '/cart' },
    ];
    const reasons: string[] = [];
    const onReject = (reason: string) => reasons.push(reason);
    // tap: stamp /home vs request /products
    expect(
      validateDecision({ action: 'tap', targetId: 'tab.products' }, stamped, onReject, '/products')
        .action,
    ).toBe('ask');
    // type: stamp /cart vs request /products
    expect(
      validateDecision(
        { action: 'type', targetId: 'catalog.search', text: 'milk' },
        stamped,
        onReject,
        '/products',
      ).action,
    ).toBe('ask');
    // submit: same stamped search element, no submit capability needed
    // for the route check to fire first
    expect(
      validateDecision(
        { action: 'submit', targetId: 'catalog.search' },
        stamped,
        onReject,
        '/products',
      ).action,
    ).toBe('ask');
    // sensitive element stamped elsewhere: route reject wins over the
    // sensitive ask (no targetId invitation in the decision)
    const sensitive = validateDecision(
      { action: 'tap', targetId: 'address.save' },
      stamped,
      onReject,
      '/products',
    );
    expect(sensitive).toEqual({ action: 'ask', say: 'Which one would you like me to use?' });
    expect(reasons).toEqual([
      'element-route-mismatch',
      'element-route-mismatch',
      'element-route-mismatch',
      'element-route-mismatch',
    ]);
  });

  test('matching stamp passes; absent stamp and absent request route stay backward compatible', () => {
    const stamped: ScreenElementInput[] = [{ ...elements[0]!, route: '/products' }];
    expect(
      validateDecision({ action: 'tap', targetId: 'tab.products' }, stamped, undefined, '/products')
        .action,
    ).toBe('tap');
    // No request route supplied (older callers): stamp is not compared.
    expect(validateDecision({ action: 'tap', targetId: 'tab.products' }, stamped).action).toBe(
      'tap',
    );
    // Element without a stamp (older clients): no route check.
    expect(
      validateDecision(
        { action: 'tap', targetId: 'tab.products' },
        elements,
        undefined,
        '/products',
      ).action,
    ).toBe('tap');
  });

  test('empty snapshot route (unknown at startup) is accepted and skips stamp comparison', async () => {
    const stamped: ScreenElementInput[] = [{ ...elements[0]!, route: '/products' }];
    // '' = unknown route: validateDecision must not compare stamps.
    expect(
      validateDecision({ action: 'tap', targetId: 'tab.products' }, stamped, undefined, '').action,
    ).toBe('tap');
    // Snapshot-level: route '' passes input validation end-to-end via decide().
    const decision = await serviceWith([
      '{"action":"tap","targetId":"tab.products","say":"Opening Products"}',
    ]).decide({
      task: 'open products',
      snapshot: { route: '', elements: stamped },
      history: [],
    });
    expect(decision.action).toBe('tap');
  });

  test('attempt order: text first on rich snapshots, vision first on sparse', () => {
    expect(screenStepAttemptRoles(false, 80)).toEqual(['primary-text', 'fallback-text']);
    expect(screenStepAttemptRoles(true, 80)).toEqual([
      'primary-text',
      'primary-image',
      'fallback-text',
    ]);
    expect(screenStepAttemptRoles(true, 24)).toEqual([
      'primary-text',
      'primary-image',
      'fallback-text',
    ]);
    expect(screenStepAttemptRoles(true, 23)).toEqual([
      'primary-image',
      'primary-text',
      'fallback-text',
    ]);
    expect(screenStepAttemptRoles(true, 0)).toEqual([
      'primary-image',
      'primary-text',
      'fallback-text',
    ]);
  });
});

describe('ScreenStepService.decide', () => {
  test('parses fenced JSON from the model and validates it', async () => {
    const decision = await serviceWith([
      '```json\n{"action":"tap","targetId":"tab.products","say":"Opening Products"}\n```',
    ]).decide(input);
    expect(decision).toEqual({ action: 'tap', targetId: 'tab.products', say: 'Opening Products' });
  });

  test('unparseable model output degrades to done with the could-not-work-out copy', async () => {
    const decision = await serviceWith(['I think you should tap products maybe']).decide(input);
    expect(decision.action).toBe('done');
    expect(decision.say).toBe('I could not work out the next step for that.');
  });

  test('exhausted ladder (all attempts fail) degrades to done with the too-long copy', async () => {
    const failing = {
      invoke: async () => {
        throw new Error('upstream down');
      },
    };
    const decision = await new ScreenStepService(stubConfig, { model: failing }).decide(input);
    expect(decision.action).toBe('done');
    expect(decision.say).toBe('That took too long. Please try again.');
  });

  test('model-build failure degrades to done with the could-not-reach copy', async () => {
    // No model override + unconfigured stub config: createAssistantModel
    // throws AGENT_NOT_CONFIGURED at build time (phase 4c).
    const decision = await new ScreenStepService(stubConfig).decide(input);
    expect(decision.action).toBe('done');
    expect(decision.say).toBe('I could not reach the assistant just now. Please try again.');
  });

  test('only the last 6 history entries reach the model (full history still accepted)', async () => {
    const seenPayloads: string[] = [];
    const capturing = {
      invoke: async (messages: { content: unknown }[]) => {
        seenPayloads.push(messages[1]!.content as string);
        return { content: '{"action":"done","say":"Done."}' };
      },
    };
    const svc = new ScreenStepService(stubConfig, { model: capturing });
    const history = Array.from({ length: 10 }, (_, i) => ({
      action: 'tap',
      result: `step-${i}`,
    }));
    const decision = await svc.decide({ ...input, history });
    expect(decision.action).toBe('done');
    const payload = JSON.parse(seenPayloads[0]!) as { history: { result?: string }[] };
    expect(payload.history).toHaveLength(6);
    expect(payload.history.map((entry) => entry.result)).toEqual([
      'step-4',
      'step-5',
      'step-6',
      'step-7',
      'step-8',
      'step-9',
    ]);
  });

  test('image attempt failure retries primary snapshot-only (no image to fallback)', async () => {
    const seenContents: unknown[] = [];
    const flakyVision = {
      invoke: async (messages: { content: unknown }[]) => {
        seenContents.push(messages[1]!.content);
        if (Array.isArray(messages[1]!.content)) throw new Error('vision upstream down');
        return { content: '{"action":"tap","targetId":"tab.products"}' };
      },
    };
    const svc = new ScreenStepService(stubConfig, { model: flakyVision });
    const jpeg = Buffer.alloc(300, 7).toString('base64');
    const decision = await svc.decide({ ...input, imageBase64: jpeg });
    expect(decision.action).toBe('tap');
    expect(seenContents).toHaveLength(2);
    expect(Array.isArray(seenContents[0])).toBe(true);
    expect(typeof seenContents[1]).toBe('string');
  });

  test('malformed snapshot input is rejected with BadRequest before any model call', async () => {
    const svc = serviceWith(['{"action":"done"}']);
    await expect(
      svc.decide({
        task: 'add milk',
        snapshot: { route: '/home', elements: [{ id: 'x' } as never] },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  test('empty task is rejected', async () => {
    const svc = serviceWith(['{"action":"done"}']);
    await expect(
      svc.decide({ task: '   ', snapshot: { route: '/home', elements: [] } }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  test('screenshot attaches as an image_url part; invalid/oversize images rejected pre-model', async () => {
    const seen: unknown[] = [];
    const capturing = {
      invoke: async (messages: unknown[]) => {
        seen.push(messages);
        return { content: '{"action":"done","say":"Done."}' };
      },
    };
    const svc = new ScreenStepService(stubConfig, { model: capturing });
    const jpeg = Buffer.alloc(300, 7).toString('base64');
    const decision = await svc.decide({ ...input, imageBase64: jpeg });
    expect(decision.action).toBe('done');
    const human = (seen[0] as { content: unknown }[])[1]!;
    const parts = human.content as { type: string; image_url?: { url: string } }[];
    expect(parts[0]!.type).toBe('text');
    expect(parts[1]!.type).toBe('image_url');
    expect(parts[1]!.image_url?.url).toBe(`data:image/jpeg;base64,${jpeg}`);

    const callsBefore = seen.length;
    await expect(svc.decide({ ...input, imageBase64: 'not base64!!' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(svc.decide({ ...input, imageBase64: 'A'.repeat(101) })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      svc.decide({ ...input, imageBase64: `${'A'.repeat(100)}==` }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.decide({ ...input, imageBase64: 'AAAA' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      svc.decide({ ...input, imageBase64: Buffer.alloc(700000, 1).toString('base64') }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(seen.length).toBe(callsBefore);
  });

  test('empty primary reply falls back to the fallback model', async () => {
    const primary = { invoke: async () => ({ content: '' }) };
    const fallback = {
      invoke: async () => ({ content: '{"action":"tap","targetId":"tab.products"}' }),
    };
    const decision = await new ScreenStepService(stubConfig, { model: primary, fallback }).decide(
      input,
    );
    expect(decision.action).toBe('tap');
    expect(decision.targetId).toBe('tab.products');
  });

  test('decide() rejects a model tap on an element stamped with another route', async () => {
    const svc = serviceWith(['{"action":"tap","targetId":"tab.products"}']);
    const decision = await svc.decide({
      task: 'add milk',
      snapshot: { route: '/home', elements: [{ ...elements[0]!, route: '/cart' }] },
    });
    expect(decision.action).toBe('ask');
  });

  test('decide() rejects a non-string/oversize element route before any model call', async () => {
    const svc = serviceWith(['{"action":"done"}']);
    await expect(
      svc.decide({
        task: 'add milk',
        snapshot: { route: '/home', elements: [{ ...elements[0]!, route: 42 as never }] },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.decide({
        task: 'add milk',
        snapshot: {
          route: '/home',
          elements: [{ ...elements[0]!, route: `/${'x'.repeat(200)}` }],
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  test('duplicate element ids, negative rect, non-array history are rejected; empty route is accepted', async () => {
    const svc = serviceWith(['{"action":"done"}']);
    const first = elements[0]!;
    await expect(
      svc.decide({ task: 'x', snapshot: { route: '/home', elements: [first, first] } }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // '' = unknown route at snapshot time (startup edge): accepted, not rejected.
    await expect(
      svc.decide({ task: 'x', snapshot: { route: '', elements: [] } }),
    ).resolves.toMatchObject({ action: 'done' });
    await expect(
      svc.decide({
        task: 'x',
        snapshot: {
          route: '/home',
          elements: [{ ...first, rect: { x: 0, y: 0, width: -5, height: 10 } }],
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.decide({
        task: 'x',
        snapshot: { route: '/home', elements: [] },
        history: 'nope' as never,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
