import { spawn } from 'node:child_process';

/**
 * Minimal PCM16 WAV handling for the Meta transcribe endpoint, which only
 * accepts mono s16le at 16000 or 24000 Hz. Normalizes any PCM16 WAV
 * (any channel count / sample rate) to mono 16000 Hz s16le.
 * Throws Error('STT_INVALID_AUDIO') on anything else.
 */
const TARGET_RATE = 16000;

function invalid(): Error {
  return new Error('STT_INVALID_AUDIO');
}

interface WavInfo {
  channels: number;
  sampleRate: number;
  dataStart: number;
  dataLength: number;
}

function parseWav(buf: Buffer): WavInfo {
  if (
    buf.length < 44 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw invalid();
  }
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let audioFormat = 0;
  let dataStart = -1;
  let dataLength = 0;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkId === 'fmt ') {
      if (chunkStart + 16 > buf.length) throw invalid();
      audioFormat = buf.readUInt16LE(chunkStart);
      channels = buf.readUInt16LE(chunkStart + 2);
      sampleRate = buf.readUInt32LE(chunkStart + 4);
      bitsPerSample = buf.readUInt16LE(chunkStart + 14);
    } else if (chunkId === 'data') {
      dataStart = chunkStart;
      dataLength = Math.min(chunkSize, buf.length - chunkStart);
      break;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }
  if (
    audioFormat !== 1 ||
    bitsPerSample !== 16 ||
    channels < 1 ||
    sampleRate < 1 ||
    dataStart < 0 ||
    dataLength < 2
  ) {
    throw invalid();
  }
  return { channels, sampleRate, dataStart, dataLength };
}

function encodeWavPcm16Mono(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const out = Buffer.alloc(44 + dataBytes);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i += 1) out.writeInt16LE(samples[i] as number, 44 + i * 2);
  return out;
}

/** Downmix to mono and linear-resample to 16000 Hz. Already-conforming input is re-encoded canonically. */
export function normalizeWavForMetaTranscribe(input: Buffer): Buffer {
  const { channels, sampleRate, dataStart, dataLength } = parseWav(input);
  const frameBytes = channels * 2;
  const frames = Math.floor(dataLength / frameBytes);
  if (frames < 1) throw invalid();
  const mono = new Float64Array(frames);
  for (let f = 0; f < frames; f += 1) {
    let sum = 0;
    for (let c = 0; c < channels; c += 1) {
      sum += input.readInt16LE(dataStart + (f * channels + c) * 2);
    }
    mono[f] = sum / channels;
  }
  if (sampleRate === TARGET_RATE) {
    return encodeWavPcm16Mono(
      Int16Array.from(mono, (v) => Math.round(v)),
      TARGET_RATE,
    );
  }
  const outFrames = Math.max(1, Math.round((frames * TARGET_RATE) / sampleRate));
  const out = new Int16Array(outFrames);
  for (let i = 0; i < outFrames; i += 1) {
    const pos = (i * sampleRate) / TARGET_RATE;
    const lo = Math.floor(pos);
    const hi = Math.min(frames - 1, lo + 1);
    const frac = pos - lo;
    const a = mono[lo] as number;
    const b = mono[hi] as number;
    out[i] = Math.round(a + (b - a) * frac);
  }
  return encodeWavPcm16Mono(out, TARGET_RATE);
}

/**
 * Transcode arbitrary compressed audio (e.g. the M4A/AAC the phone recorder
 * produces — expo-audio has no WAV/PCM output format on Android) to mono
 * 16 kHz WAV via ffmpeg on stdin/stdout. Any failure → STT_INVALID_AUDIO.
 */
export function transcodeAudioTo16kWav(input: Buffer, ffmpegPath?: string): Promise<Buffer> {
  const ffmpeg = ffmpegPath || 'ffmpeg';
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      ['-v', 'error', '-i', 'pipe:0', '-ar', '16000', '-ac', '1', '-f', 'wav', 'pipe:1'],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(invalid());
    }, 30000);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 8_000_000) {
        child.kill('SIGKILL');
        clearTimeout(timer);
        reject(invalid());
        return;
      }
      chunks.push(chunk);
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(err.code === 'ENOENT' ? new Error('STT_NOT_CONFIGURED') : invalid());
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(invalid());
        return;
      }
      try {
        resolve(normalizeWavForMetaTranscribe(Buffer.concat(chunks)));
      } catch {
        reject(invalid());
      }
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

/**
 * Entry point used by the transcribe endpoint: WAV input is normalized
 * directly; anything else (M4A/AAC/WEBM from phone recorders) is transcoded
 * first. Throws Error('STT_INVALID_AUDIO') on unsupported/unreadable audio.
 */
export async function normalizeAudioForMetaTranscribe(
  input: Buffer,
  ffmpegPath?: string,
): Promise<Buffer> {
  if (
    input.length >= 12 &&
    input.toString('ascii', 0, 4) === 'RIFF' &&
    input.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return normalizeWavForMetaTranscribe(input);
  }
  return transcodeAudioTo16kWav(input, ffmpegPath);
}
