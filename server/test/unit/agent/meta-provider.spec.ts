import { jest } from '@jest/globals';
import { ConfigService } from '../../../src/config/config.service.js';
import { readEnv } from '../../../src/config/env.schema.js';
import { createAssistantModel } from '../../../src/modules/agent/infrastructure/llm/llm.factory.js';
import { AgentConfiguration } from '../../../src/modules/agent/infrastructure/config.js';
import type { AdminConfig } from '../../../src/modules/app-config/contracts/config.js';

const chatResponse = () =>
  new Response(
    JSON.stringify({
      id: 'synthetic-response',
      object: 'chat.completion',
      created: 0,
      model: 'synthetic',
      choices: [
        { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Hello.' } },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

describe('Meta assistant model selection', () => {
  test('meta model is primary and the configured nvidia model is the fallback', async () => {
    const calls: { url: string; authorization: string; model: string }[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request && !init ? input : new Request(input, init);
      const body = (await request.json()) as { model?: string };
      calls.push({
        url: request.url,
        authorization: request.headers.get('authorization') ?? '',
        model: body.model ?? '',
      });
      return chatResponse();
    });
    const env = readEnv({
      NODE_ENV: 'test',
      AGENT_ENABLED: 'true',
      LLM_PROVIDER: 'nvidia',
      LLM_MODEL: 'nvidia/nemotron-test',
      NVIDIA_API_KEY: 'nvidia-synthetic-key',
      META_API_KEY: 'meta-synthetic-key',
      META_BASE_URL: 'https://meta.example.test/v1',
    });
    const config = new ConfigService(env);
    expect(new AgentConfiguration(config, {} as AdminConfig).configured()).toBe(true);

    const { model, fallback } = await createAssistantModel(config);
    expect(fallback).toBeDefined();
    await model.invoke('Hello.');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://meta.example.test/v1/chat/completions');
    expect(calls[0]?.authorization).toBe('Bearer meta-synthetic-key');
    expect(calls[0]?.model).toBe('muse-ember-1.1');

    await fallback!.invoke('Hello.');
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect(calls[1]?.authorization).toBe('Bearer nvidia-synthetic-key');
    expect(calls[1]?.model).toBe('nvidia/nemotron-test');
  });

  test('meta model works without a legacy provider configuration', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => chatResponse());
    const env = readEnv({
      NODE_ENV: 'test',
      AGENT_ENABLED: 'true',
      META_API_KEY: 'meta-synthetic-key',
      META_BASE_URL: 'https://meta.example.test/v1',
      META_MODEL: 'muse-ember-1.1',
    });
    const config = new ConfigService(env);
    expect(new AgentConfiguration(config, {} as AdminConfig).configured()).toBe(true);
    const { model, fallback } = await createAssistantModel(config);
    expect(fallback).toBeUndefined();
    await expect(model.invoke('Hello.')).resolves.toBeDefined();
  });

  test('meta credentials must be paired and the base URL must be HTTPS', () => {
    expect(() => readEnv({ META_API_KEY: 'meta-synthetic-key' })).toThrow(/META_BASE_URL/);
    expect(() => readEnv({ META_BASE_URL: 'https://meta.example.test/v1' })).toThrow(
      /META_API_KEY/,
    );
    expect(() =>
      readEnv({ META_API_KEY: 'k', META_BASE_URL: 'http://meta.example.test/v1' }),
    ).toThrow(/META_BASE_URL/);
  });

  test('LLM_PROVIDER=meta is selectable and needs no LLM_MODEL or legacy key', async () => {
    const calls: { url: string; authorization: string; model: string }[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request && !init ? input : new Request(input, init);
      const body = (await request.json()) as { model?: string };
      calls.push({
        url: request.url,
        authorization: request.headers.get('authorization') ?? '',
        model: body.model ?? '',
      });
      return chatResponse();
    });
    const env = readEnv({
      NODE_ENV: 'test',
      AGENT_ENABLED: 'true',
      LLM_PROVIDER: 'meta',
      META_API_KEY: 'meta-synthetic-key',
      META_BASE_URL: 'https://meta.example.test/v1',
    });
    expect(env.META_MODEL).toBe('muse-ember-1.1');
    const config = new ConfigService(env);
    expect(new AgentConfiguration(config, {} as AdminConfig).configured()).toBe(true);
    const { model, fallback } = await createAssistantModel(config);
    expect(fallback).toBeUndefined();
    await model.invoke('Hello.');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://meta.example.test/v1/chat/completions');
    expect(calls[0]?.authorization).toBe('Bearer meta-synthetic-key');
    expect(calls[0]?.model).toBe('muse-ember-1.1');
  });

  test('LLM_PROVIDER=meta with an NVIDIA key gets the default NVIDIA fallback', async () => {
    const calls: { url: string; authorization: string; model: string }[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request && !init ? input : new Request(input, init);
      const body = (await request.json()) as { model?: string };
      calls.push({
        url: request.url,
        authorization: request.headers.get('authorization') ?? '',
        model: body.model ?? '',
      });
      return chatResponse();
    });
    const env = readEnv({
      NODE_ENV: 'test',
      AGENT_ENABLED: 'true',
      LLM_PROVIDER: 'meta',
      META_API_KEY: 'meta-synthetic-key',
      META_BASE_URL: 'https://meta.example.test/v1',
      NVIDIA_API_KEY: 'nvidia-synthetic-key',
    });
    const { model, fallback } = await createAssistantModel(new ConfigService(env));
    expect(fallback).toBeDefined();
    await model.invoke('Hello.');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.model).toBe('muse-ember-1.1');
    await fallback!.invoke('Hello.');
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect(calls[1]?.authorization).toBe('Bearer nvidia-synthetic-key');
    expect(calls[1]?.model).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
  });

  test('LLM_PROVIDER=meta without META credentials is rejected at env validation', () => {
    expect(() => readEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'meta' })).toThrow(/META_API_KEY/);
    expect(() => readEnv({ NODE_ENV: 'test', LLM_PROVIDER: 'meta', META_API_KEY: 'k' })).toThrow(
      /META_BASE_URL/,
    );
  });

  test('thinking=on is rejected for meta-only and never sent to the meta primary', async () => {
    // Meta as the sole selected provider: thinking would be silently dropped.
    expect(() =>
      readEnv({
        NODE_ENV: 'test',
        LLM_PROVIDER: 'meta',
        META_API_KEY: 'meta-synthetic-key',
        META_BASE_URL: 'https://meta.example.test/v1',
        LLM_THINKING: 'on',
      }),
    ).toThrow(/LLM_THINKING/);
    // Meta configured with no legacy provider: same rejection.
    expect(() =>
      readEnv({
        NODE_ENV: 'test',
        META_API_KEY: 'meta-synthetic-key',
        META_BASE_URL: 'https://meta.example.test/v1',
        LLM_THINKING: 'on',
      }),
    ).toThrow(/LLM_THINKING/);

    // Meta primary + nvidia fallback with thinking=on: allowed, because the
    // nvidia fallback receives enable_thinking; the meta request must not.
    const bodies: Record<string, unknown>[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request && !init ? input : new Request(input, init);
      bodies.push((await request.json()) as Record<string, unknown>);
      return chatResponse();
    });
    const env = readEnv({
      NODE_ENV: 'test',
      AGENT_ENABLED: 'true',
      LLM_PROVIDER: 'nvidia',
      LLM_MODEL: 'nvidia/nemotron-test',
      NVIDIA_API_KEY: 'nvidia-synthetic-key',
      META_API_KEY: 'meta-synthetic-key',
      META_BASE_URL: 'https://meta.example.test/v1',
      LLM_THINKING: 'on',
    });
    const { model, fallback } = await createAssistantModel(new ConfigService(env));
    await model.invoke('Hello.');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.model).toBe('muse-ember-1.1');
    expect(bodies[0]?.chat_template_kwargs).toBeUndefined();
    expect(bodies[0]?.reasoning).toBeUndefined();
    await fallback!.invoke('Hello.');
    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.model).toBe('nvidia/nemotron-test');
    expect(bodies[1]?.chat_template_kwargs).toEqual({ enable_thinking: true });
  });
});
