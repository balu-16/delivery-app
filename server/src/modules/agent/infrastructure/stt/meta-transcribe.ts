import type { ConfigService } from '../../../../config/config.service.js';
import { metaAssistantConfigured } from '../llm/llm.factory.js';

export interface MetaTranscriber {
  transcribe(wav: Buffer): Promise<{ text: string }>;
}

const DEFAULT_TRANSCRIBE_MODEL = 'muse-voice-transcribe-1.0';
const TIMEOUT_MS = 30000;

/**
 * Meta Muse Voice Transcribe (file endpoint): POST {META_BASE_URL}/asr/transcribe
 * as multipart/form-data with a JSON `request` part and the `audio` part.
 * Expects mono s16le WAV at 16000/24000 Hz — callers normalize first.
 */
export function createMetaTranscriber(config: ConfigService): MetaTranscriber {
  return {
    async transcribe(wav: Buffer): Promise<{ text: string }> {
      if (!metaAssistantConfigured(config)) throw new Error('STT_NOT_CONFIGURED');
      const base = (config.get('META_BASE_URL') as string).replace(/\/$/, '');
      const model =
        (config.get('META_TRANSCRIBE_MODEL') as string | undefined)?.trim() ||
        DEFAULT_TRANSCRIBE_MODEL;
      const form = new FormData();
      form.append(
        'request',
        new Blob([JSON.stringify({ model, audioEncoding: 'WAV', mode: 'PUSH_TO_TALK' })], {
          type: 'application/json',
        }),
      );
      form.append('audio', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'utterance.wav');
      let response: Response;
      try {
        response = await fetch(`${base}/asr/transcribe`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.get('META_API_KEY')}`,
            Accept: 'application/json',
          },
          body: form,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw new Error('STT_UPSTREAM_FAILED');
      }
      if (!response.ok) throw new Error('STT_UPSTREAM_FAILED');
      const body = (await response.json().catch(() => null)) as { transcript?: unknown } | null;
      if (!body || typeof body.transcript !== 'string') throw new Error('STT_UPSTREAM_FAILED');
      return { text: body.transcript };
    },
  };
}
