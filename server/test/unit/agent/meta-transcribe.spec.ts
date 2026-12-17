import { jest } from '@jest/globals';
import { ConfigService } from '../../../src/config/config.service.js';
import { readEnv } from '../../../src/config/env.schema.js';
import { createMetaTranscriber } from '../../../src/modules/agent/infrastructure/stt/meta-transcribe.js';
import { normalizeWavForMetaTranscribe } from '../../../src/modules/agent/infrastructure/stt/wav.js';

function encodeWav(samples: number[], channels: number, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const out = Buffer.alloc(44 + dataBytes);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * channels * 2, 28);
  out.writeUInt16LE(channels * 2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(dataBytes, 40);
  samples.forEach((s, i) => out.writeInt16LE(s, 44 + i * 2));
  return out;
}

describe('WAV normalization for Meta transcribe', () => {
  test('44.1kHz stereo downmixes + resamples to mono 16kHz', () => {
    const frames = 4410; // 0.1s at 44.1kHz, constant +1000/-1000 per channel -> mono 0? use distinct: L=1000,R=3000 -> 2000
    const samples: number[] = [];
    for (let i = 0; i < frames; i += 1) samples.push(1000, 3000);
    const out = normalizeWavForMetaTranscribe(encodeWav(samples, 2, 44100));
    expect(out.toString('ascii', 0, 4)).toBe('RIFF');
    expect(out.readUInt16LE(22)).toBe(1); // channels
    expect(out.readUInt32LE(24)).toBe(16000); // sample rate
    const dataBytes = out.readUInt32LE(40);
    expect(dataBytes / 2).toBeGreaterThanOrEqual(1598);
    expect(dataBytes / 2).toBeLessThanOrEqual(1602);
    expect(out.readInt16LE(44)).toBe(2000);
    expect(out.readInt16LE(44 + 2 * 100)).toBe(2000);
  });

  test('16kHz mono passes through with identical samples', () => {
    const samples = [0, 100, -200, 300, -400, 500];
    const out = normalizeWavForMetaTranscribe(encodeWav(samples, 1, 16000));
    expect(out.readUInt32LE(40) / 2).toBe(samples.length);
    samples.forEach((s, i) => expect(out.readInt16LE(44 + i * 2)).toBe(s));
  });

  test('non-WAV and truncated input throw STT_INVALID_AUDIO', () => {
    expect(() =>
      normalizeWavForMetaTranscribe(Buffer.from('not a wav file at all........')),
    ).toThrow('STT_INVALID_AUDIO');
    expect(() => normalizeWavForMetaTranscribe(Buffer.alloc(10))).toThrow('STT_INVALID_AUDIO');
  });
});

describe('Meta transcribe adapter', () => {
  test('posts multipart request+audio to /asr/transcribe and returns transcript', async () => {
    const seen: { url: string; auth: string; requestPart: string; audioSize: number }[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers as Record<string, string>);
      const form = init?.body as FormData;
      seen.push({
        url,
        auth: headers.get('authorization') ?? '',
        requestPart: await (form.get('request') as Blob).text(),
        audioSize: (form.get('audio') as Blob).size,
      });
      return new Response(
        JSON.stringify({ transcript: 'add milk please', audioDurationMs: 1200 }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    });
    const config = new ConfigService(
      readEnv({
        NODE_ENV: 'test',
        AGENT_ENABLED: 'true',
        META_API_KEY: 'meta-synthetic-key',
        META_BASE_URL: 'https://meta.example.test/v1',
      }),
    );
    const wav = normalizeWavForMetaTranscribe(encodeWav([1, 2, 3], 1, 16000));
    await expect(createMetaTranscriber(config).transcribe(wav)).resolves.toEqual({
      text: 'add milk please',
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('https://meta.example.test/v1/asr/transcribe');
    expect(seen[0]?.auth).toBe('Bearer meta-synthetic-key');
    expect(JSON.parse(seen[0]?.requestPart ?? '{}')).toEqual({
      model: 'muse-voice-transcribe-1.0',
      audioEncoding: 'WAV',
      mode: 'PUSH_TO_TALK',
    });
    expect(seen[0]?.audioSize).toBe(wav.length);
  });

  test('upstream failure and missing config map to coded errors', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('nope', { status: 500 }));
    const configured = new ConfigService(
      readEnv({
        NODE_ENV: 'test',
        AGENT_ENABLED: 'true',
        META_API_KEY: 'meta-synthetic-key',
        META_BASE_URL: 'https://meta.example.test/v1',
      }),
    );
    await expect(createMetaTranscriber(configured).transcribe(Buffer.alloc(44))).rejects.toThrow(
      'STT_UPSTREAM_FAILED',
    );
    const unconfigured = new ConfigService(readEnv({ NODE_ENV: 'test', AGENT_ENABLED: 'true' }));
    await expect(createMetaTranscriber(unconfigured).transcribe(Buffer.alloc(44))).rejects.toThrow(
      'STT_NOT_CONFIGURED',
    );
  });
});
