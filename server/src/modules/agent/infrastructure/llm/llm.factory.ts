import { initChatModel } from 'langchain';
import type { ConfigService } from '../../../../config/config.service.js';
import { ScriptedChatModel } from './fake-model.js';

const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const META_DEFAULT_MODEL = 'muse-ember-1.1';

export function metaAssistantConfigured(config: ConfigService): boolean {
  return Boolean(config.get('META_API_KEY') && config.get('META_BASE_URL'));
}

/** Label of the primary model the factory resolves (Meta when configured). */
export function configuredModelLabel(config: ConfigService): string {
  if (metaAssistantConfigured(config))
    return `meta/${config.get('META_MODEL')?.trim() || META_DEFAULT_MODEL}`;
  return `${config.get('LLM_PROVIDER') || 'none'}/${config.get('LLM_MODEL') || 'none'}`;
}

function apiKeyFor(provider: string, config: ConfigService): string {
  if (provider === 'bedrock') return '';
  if (provider === 'meta') return config.get('META_API_KEY');
  if (provider === 'anthropic') return config.get('ANTHROPIC_API_KEY');
  if (provider === 'google') return config.get('GOOGLE_API_KEY');
  if (provider === 'nvidia') return config.get('NVIDIA_API_KEY');
  return config.get('OPENAI_API_KEY');
}

async function buildModel(provider: string, modelName: string, config: ConfigService) {
  const modelProvider =
    provider === 'openai_compatible' || provider === 'nvidia' || provider === 'meta'
      ? 'openai'
      : provider;
  const apiKey = apiKeyFor(provider, config);
  if (provider !== 'bedrock' && !apiKey) throw new Error('AGENT_NOT_CONFIGURED');
  if (provider === 'meta' && !config.get('META_BASE_URL')) throw new Error('AGENT_NOT_CONFIGURED');
  if (provider === 'openai_compatible' && !config.get('LLM_BASE_URL'))
    throw new Error('AGENT_NOT_CONFIGURED');

  const thinking = config.get('LLM_THINKING') === 'on';
  const options = {
    modelProvider,
    temperature: config.get('LLM_TEMPERATURE'),
    maxTokens: config.get('LLM_MAX_OUTPUT_TOKENS'),
    timeout: config.get('LLM_TIMEOUT_MS'),
    maxRetries: config.get('LLM_MAX_RETRIES'),
    ...(apiKey ? { apiKey } : {}),
    ...(provider === 'openai_compatible'
      ? { configuration: { baseURL: config.get('LLM_BASE_URL') } }
      : {}),
    ...(provider === 'meta' ? { configuration: { baseURL: config.get('META_BASE_URL') } } : {}),
    ...(provider === 'nvidia'
      ? { configuration: { baseURL: config.get('LLM_BASE_URL') || NVIDIA_BASE_URL }, topP: 0.95 }
      : {}),
    ...(provider === 'openai_compatible' &&
    config.get('OPENROUTER_REASONING') !== 'provider_default'
      ? { modelKwargs: { reasoning: { enabled: config.get('OPENROUTER_REASONING') === 'on' } } }
      : {}),
    // NVIDIA thinking arrives through the endpoint's chat template; never sent to other providers.
    ...(provider === 'nvidia' && thinking
      ? { modelKwargs: { chat_template_kwargs: { enable_thinking: true } } }
      : {}),
    ...(provider === 'google' && thinking ? { thinkingLevel: 'high' } : {}),
    ...(provider === 'bedrock' ? { region: config.get('AWS_REGION') } : {}),
  };
  const model = await initChatModel(modelName, options);
  if (typeof model.bindTools !== 'function') throw new Error('MODEL_TOOL_CALLING_UNAVAILABLE');
  return model;
}

/** Provider-specific configuration is confined to this factory. Labels name
 *  the models actually built, for logs and usage records. */
export async function createAssistantModel(config: ConfigService) {
  const provider = config.get('LLM_PROVIDER');
  const metaConfigured = metaAssistantConfigured(config);
  if (provider === 'fake' && !metaConfigured) {
    if (config.get('NODE_ENV') === 'production') throw new Error('FAKE_MODEL_IN_PRODUCTION');
    return {
      model: new ScriptedChatModel(),
      fallback: undefined,
      modelLabel: 'fake/scripted',
      fallbackLabel: undefined,
    };
  }
  if (!provider && !metaConfigured) throw new Error('AGENT_NOT_CONFIGURED');

  let legacyModel: Awaited<ReturnType<typeof buildModel>> | undefined;
  let legacyFallbackModel: Awaited<ReturnType<typeof buildModel>> | undefined;
  let legacyLabel: string | undefined;
  let legacyFallbackLabel: string | undefined;
  let legacyError: unknown;
  // LLM_PROVIDER=meta selects the meta primary directly (META_MODEL, no
  // LLM_MODEL required); the legacy/provider=nvidia wiring remains the
  // selectable fallback path when a legacy provider is configured instead.
  if (provider && provider !== 'fake' && provider !== 'meta') {
    try {
      const modelName = config.get('LLM_MODEL');
      if (!modelName) throw new Error('AGENT_NOT_CONFIGURED');
      legacyModel = await buildModel(provider, modelName, config);
      legacyLabel = `${provider}/${modelName}`;
      const fallbackName = config.get('LLM_FALLBACK_MODEL');
      if (fallbackName) {
        legacyFallbackModel = await buildModel(provider, fallbackName, config);
        legacyFallbackLabel = `${provider}/${fallbackName}`;
      }
    } catch (error) {
      legacyError = error;
      if (!metaConfigured) throw error;
    }
  }

  if (metaConfigured) {
    const metaModelName = config.get('META_MODEL')?.trim() || META_DEFAULT_MODEL;
    const metaModel = await buildModel('meta', metaModelName, config);
    let fallback = legacyModel ?? legacyFallbackModel;
    let fallbackLabel = legacyModel ? legacyLabel : legacyFallbackLabel;
    // Meta Ember is the primary; NVIDIA is the automatic fallback when a
    // key is configured and no legacy fallback model was built. A fallback
    // build failure must never take the primary path down with it.
    if (!fallback && config.get('NVIDIA_API_KEY')) {
      try {
        const fallbackName =
          config.get('LLM_FALLBACK_MODEL')?.trim() || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
        fallback = await buildModel('nvidia', fallbackName, config);
        fallbackLabel = `nvidia/${fallbackName}`;
      } catch {
        fallback = undefined;
        fallbackLabel = undefined;
      }
    }
    return { model: metaModel, fallback, modelLabel: `meta/${metaModelName}`, fallbackLabel };
  }
  if (!legacyModel)
    throw legacyError instanceof Error ? legacyError : new Error('AGENT_NOT_CONFIGURED');
  return {
    model: legacyModel,
    fallback: legacyFallbackModel,
    modelLabel: legacyLabel ?? configuredModelLabel(config),
    fallbackLabel: legacyFallbackLabel,
  };
}
