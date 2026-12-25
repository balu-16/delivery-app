import { jest } from '@jest/globals';
import { BadRequestException, HttpException } from '@nestjs/common';
import { ConfigService } from '../../../src/config/config.service.js';
import type { Env } from '../../../src/config/env.schema.js';
import { AGENT_DISCLOSURE_VERSION } from '../../../src/modules/agent/contracts/agent.js';
import { CustomerAgentService } from '../../../src/modules/agent/infrastructure/agent-service.js';
import { AgentConfiguration } from '../../../src/modules/agent/infrastructure/config.js';
import {
  QUOTA_DONE,
  ScreenStepService,
} from '../../../src/modules/agent/infrastructure/screen-step.js';
import type {
  ScreenStepRecord,
  ScreenStepStore,
  ScreenStepUsage,
} from '../../../src/modules/agent/infrastructure/screen-steps.js';
import type { AdminConfig } from '../../../src/modules/app-config/contracts/config.js';
import type { IdentityAuthorizer } from '../../../src/modules/identity/contracts/identity.js';

/** F-03 / F-22 / F-23: the screen-step gate, quota, metering and image mode. */
const USER = '10000000-0000-4000-8000-000000000001';
const RUN = '3b1f8a52-1c3e-4c1a-9d7e-2f0b7e6a9c11';

interface World {
  consent: boolean;
  flag: boolean;
  env: Partial<Env>;
  config: Record<string, unknown>;
  usage: ScreenStepUsage;
  failRecord?: boolean;
}

function build(overrides: Partial<World> = {}) {
  const world: World = {
    consent: true,
    flag: true,
    env: {},
    config: {
      agent_daily_screen_steps_per_user: 300,
      agent_daily_token_budget_per_user: 50000,
      agent_screen_image_mode: 'off',
    },
    usage: { screenSteps: 0, tokens: 0 },
    ...overrides,
  };
  const runtime = new ConfigService({
    AGENT_ENABLED: 'true',
    LANGSMITH_TRACING: 'false',
    LLM_PROVIDER: 'fake',
    LLM_MODEL: '',
    META_API_KEY: '',
    META_BASE_URL: '',
    NODE_ENV: 'test',
    ...world.env,
  } as Env);
  const admin = {
    flag: async () => world.flag,
    get: async (key: string) => world.config[key],
  } as unknown as AdminConfig;
  const identity = {
    hasConsent: jest.fn(async () => world.consent),
  } as unknown as IdentityAuthorizer;
  const agent = new CustomerAgentService(
    new AgentConfiguration(runtime, admin),
    identity,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    false,
  );
  const records: ScreenStepRecord[] = [];
  const steps: ScreenStepStore = {
    usageToday: jest.fn(async () => world.usage),
    record: jest.fn(async (row: ScreenStepRecord) => {
      if (world.failRecord) throw new Error('database down');
      records.push(row);
    }),
  };
  const seen: unknown[][] = [];
  const model = {
    invoke: jest.fn(async (messages: unknown[]) => {
      seen.push(messages);
      return {
        content: '{"action":"tap","targetId":"tab.products","say":"Opening Products"}',
        usage_metadata: { input_tokens: 1200, output_tokens: 30 },
      };
    }),
  };
  const service = new ScreenStepService(
    runtime,
    { model, modelLabel: 'meta/muse-ember-1.1' },
    {
      appConfig: admin,
      authorize: (userId) => agent.assertScreenAllowed(userId),
      steps,
      taskHashKey: 'unit-test-task-hash-key',
    },
  );
  return { service, model, records, steps, seen, agent, identity, admin, runtime };
}

const request = (extra: Record<string, unknown> = {}) => ({
  task: 'add Amul toned milk to my cart',
  runId: RUN,
  stepIndex: 2,
  snapshot: {
    route: '/home',
    elements: [
      {
        id: 'tab.products',
        label: 'Products tab for 12 MG Road',
        kind: 'tab',
        rect: { x: 0, y: 0, width: 10, height: 10 },
        hasActivate: true,
        value: 'secret value',
      },
    ],
  },
  ...extra,
});

async function rejection(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

describe('screen-step availability gate (same checks as chat)', () => {
  test('without assistant consent the step is refused with 403 CONSENT_REQUIRED', async () => {
    const { service, model, steps, identity } = build({ consent: false });
    const error = await rejection(service.step(USER, request()));
    expect(error.getStatus()).toBe(403);
    expect(error.getResponse()).toEqual({ code: 'CONSENT_REQUIRED' });
    expect(identity.hasConsent).toHaveBeenCalledWith(
      USER,
      'ai_assistant',
      AGENT_DISCLOSURE_VERSION,
    );
    expect(model.invoke).not.toHaveBeenCalled();
    expect(steps.usageToday).not.toHaveBeenCalled();
    expect(steps.record).not.toHaveBeenCalled();
  });

  test('the AGENT_ENABLED kill switch refuses with 503 AGENT_NOT_CONFIGURED', async () => {
    const { service, model, steps } = build({ env: { AGENT_ENABLED: 'false' } as Partial<Env> });
    const error = await rejection(service.step(USER, request()));
    expect(error.getStatus()).toBe(503);
    expect(error.getResponse()).toEqual({ code: 'AGENT_NOT_CONFIGURED' });
    expect(model.invoke).not.toHaveBeenCalled();
    expect(steps.record).not.toHaveBeenCalled();
  });

  test('the agent_enabled feature flag refuses with 503 AGENT_NOT_CONFIGURED', async () => {
    const { service, model } = build({ flag: false });
    const error = await rejection(service.step(USER, request()));
    expect(error.getStatus()).toBe(503);
    expect(error.getResponse()).toEqual({ code: 'AGENT_NOT_CONFIGURED' });
    expect(model.invoke).not.toHaveBeenCalled();
  });

  test('an unconfigured provider refuses with 503', async () => {
    const { service } = build({ env: { LLM_PROVIDER: '' } as Partial<Env> });
    expect((await rejection(service.step(USER, request()))).getStatus()).toBe(503);
  });

  test('malformed input is a 400 and records nothing', async () => {
    const { service, steps, model } = build();
    await expect(
      service.step(USER, request({ runId: 'not-a-uuid' }) as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(model.invoke).not.toHaveBeenCalled();
    expect(steps.record).not.toHaveBeenCalled();
  });
});

describe('screen-step daily quota', () => {
  test('over the step quota returns the quota decision without calling the model', async () => {
    const { service, model, records } = build({ usage: { screenSteps: 300, tokens: 0 } });
    const decision = await service.step(USER, request());
    expect(decision).toEqual({
      action: 'done',
      failure: 'quota',
      say: 'You have used Milo a lot today. Please try again tomorrow.',
    });
    expect(decision).toEqual(QUOTA_DONE);
    expect(model.invoke).not.toHaveBeenCalled();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      userId: USER,
      runId: RUN,
      stepIndex: 2,
      action: 'done',
      failure: 'quota',
      role: 'none',
      model: null,
      inputTokens: null,
      outputTokens: null,
    });
  });

  test('a configured lower limit applies', async () => {
    const { service, model } = build({
      config: {
        agent_daily_screen_steps_per_user: 5,
        agent_daily_token_budget_per_user: 50000,
        agent_screen_image_mode: 'off',
      },
      usage: { screenSteps: 5, tokens: 0 },
    });
    expect((await service.step(USER, request())).failure).toBe('quota');
    expect(model.invoke).not.toHaveBeenCalled();
  });

  test('an exhausted daily token budget (chat + screen) also returns the quota decision', async () => {
    const { service, model } = build({ usage: { screenSteps: 3, tokens: 50000 } });
    expect((await service.step(USER, request())).failure).toBe('quota');
    expect(model.invoke).not.toHaveBeenCalled();
  });
});

describe('screen-step metering row', () => {
  test('a decided step records metadata only, with tokens and the resolved model label', async () => {
    const { service, records } = build();
    const decision = await service.step(USER, request());
    expect(decision).toEqual({ action: 'tap', targetId: 'tab.products', say: 'Opening Products' });
    expect(records).toHaveLength(1);
    const row = records[0]!;
    expect(row).toMatchObject({
      userId: USER,
      runId: RUN,
      stepIndex: 2,
      route: '/home',
      elementCount: 1,
      action: 'tap',
      targetId: 'tab.products',
      failure: null,
      role: 'primary-text',
      model: 'meta/muse-ember-1.1',
      inputTokens: 1200,
      outputTokens: 30,
    });
    expect(row.latencyMs).toBeGreaterThanOrEqual(0);
    expect(row.taskHash).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
    // No raw task, labels or values are stored.
    const stored = JSON.stringify(row);
    expect(stored).not.toContain('Amul');
    expect(stored).not.toContain('MG Road');
    expect(stored).not.toContain('secret value');
  });

  test('a failed metering write never fails the step', async () => {
    const { service } = build({ failRecord: true });
    await expect(service.step(USER, request())).resolves.toMatchObject({ action: 'tap' });
  });

  test('a client disconnect is recorded as aborted', async () => {
    const { service, records, model } = build();
    const abort = new AbortController();
    abort.abort();
    const decision = await service.step(USER, request(), abort.signal);
    expect(decision.action).toBe('done');
    expect(model.invoke).not.toHaveBeenCalled();
    expect(records[0]).toMatchObject({ failure: 'aborted', role: 'none' });
  });
});

describe('screen image mode (F-23)', () => {
  const jpeg = Buffer.alloc(300, 7).toString('base64');

  test("mode 'off' never sends the screenshot", async () => {
    const { service, seen } = build();
    await service.step(USER, request({ imageBase64: jpeg }));
    expect(seen).toHaveLength(1);
    expect(typeof (seen[0]![1] as { content: unknown }).content).toBe('string');
  });

  test("mode 'primary_only' attaches the screenshot for the primary model", async () => {
    const { service, seen } = build({
      config: {
        agent_daily_screen_steps_per_user: 300,
        agent_daily_token_budget_per_user: 50000,
        agent_screen_image_mode: 'primary_only',
      },
    });
    await service.step(USER, request({ imageBase64: jpeg }));
    const parts = (seen[0]![1] as { content: { type: string }[] }).content;
    expect(parts.map((part) => part.type)).toEqual(['text', 'image_url']);
  });

  test('GET config exposes the image mode so the client can skip capture', async () => {
    const { agent } = build();
    await expect(agent.config()).resolves.toMatchObject({ enabled: true, screenImageMode: 'off' });
  });
});
