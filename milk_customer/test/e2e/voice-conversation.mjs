#!/usr/bin/env node
// M5 Layer-A voice conversation simulation (no device, no network).
// Drives the REAL VoiceConversationController from src/agent/voice.ts with
// fake recognizer/speaker ports and a scripted agent reply, replaying the
// acceptance conversation: standby -> "Hey Milo" -> greeting spoken ->
// listening -> spoken price query -> streamed agent answer spoken ->
// listening -> spoken order query -> interrupt -> stop.
// voice.ts is TypeScript: transpiled with the app's own typescript package
// when node_modules is installed, else via Node >=22.6 type stripping.
// Env: MILO_VOICE_SRC overrides the voice.ts path (used in evidence runs
// against the not-yet-merged Milo slices; default is this checkout).
// Exit: 0 pass, 3 contract gap (voice.ts missing/unloadable), 1 assertion fail.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, '..', '..');
const voiceSrc = process.env.MILO_VOICE_SRC ?? join(appRoot, 'src', 'agent', 'voice.ts');
const outArg = process.argv.find(a => a.startsWith('--out='));
const outPath = outArg ? outArg.slice('--out='.length) : null;

const steps = [];
let failures = 0;
function step(name, fn) {
  try {
    fn();
    steps.push({ name, status: 'PASS' });
    console.log(`PASS ${name}`);
  } catch (e) {
    failures += 1;
    steps.push({ name, status: 'FAIL', detail: String(e?.message ?? e) });
    console.log(`FAIL ${name}: ${e?.message ?? e}`);
  }
}
function eq(actual, expected, what) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`);
}

async function loadVoice() {
  if (!existsSync(voiceSrc)) return null;
  try {
    const tsPath = process.env.MILO_TSC_PATH;
    const req = createRequire(join(appRoot, 'package.json'));
    let ts = null;
    try { ts = req(tsPath ?? 'typescript'); } catch { /* fall through */ }
    if (ts) {
      const source = readFileSync(voiceSrc, 'utf8');
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        fileName: 'voice.ts',
      });
      const tmp = join(here, 'evidence', '.voice.transpiled.mjs');
      mkdirSync(dirname(tmp), { recursive: true });
      writeFileSync(tmp, outputText);
      try { return await import(pathToFileURL(tmp).href); }
      finally { rmSync(tmp, { force: true }); }
    }
    return import(pathToFileURL(voiceSrc).href); // Node >=22.6 type stripping
  } catch (e) {
    console.log(`voice.ts present but unloadable: ${e?.message ?? e}`);
    return null;
  }
}

const mod = await loadVoice();
if (!mod?.VoiceConversationController) {
  const report = { harness: 'M5 voice-conversation simulation', voiceSrc, verdict: 'CONTRACT_GAP', steps: [{ name: 'load src/agent/voice.ts', status: 'FAIL', detail: 'missing or unloadable at this HEAD; Milo slices land at INT-MILO' }] };
  if (outPath) { mkdirSync(dirname(outPath), { recursive: true }); writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`); }
  console.log(`CONTRACT_GAP: no loadable VoiceConversationController at ${voiceSrc}`);
  process.exit(3);
}

const { VoiceConversationController, detectWake, speechLocaleFor } = mod;

// --- fake ports + scripted agent (mirrors app/agent.tsx wiring) ----------
const recognizer = {
  starts: [], stops: 0,
  start(lang) { this.starts.push(lang); },
  stop() { this.stops += 1; },
};
const speaker = {
  spoken: [], stops: 0, pendingDone: null,
  speak(text, lang, onDone) { this.spoken.push({ text, lang }); this.pendingDone = onDone; },
  stop() { this.stops += 1; this.pendingDone = null; },
  finishCurrent() { const d = this.pendingDone; this.pendingDone = null; d?.(); },
};
const sent = [];
const states = [];
const controller = new VoiceConversationController({
  recognizer, speaker, locale: 'en', maxNoSpeechRestarts: 2,
  greeting: () => 'Hey Lakshmi, how are you? What can I do for you today?',
  onSend: text => sent.push(text),
  onState: (state, interim) => states.push({ state, interim }),
});

step('locale map en->en-IN', () => eq(speechLocaleFor('en'), 'en-IN', 'locale'));
step('detectWake finds Hey Milo and keeps command', () =>
  eq(detectWake('Hey Milo, what is the price of milk'), { wake: true, remainder: 'what is the price of milk' }, 'wake'));

step('standby ignores speech without wake word', () => {
  controller.startStandby();
  eq(controller.state, 'standby', 'state');
  eq(recognizer.starts, ['en-IN'], 'recognizer starts');
  controller.handleResult('what is the price of milk', true);
  eq(sent, [], 'sent');
  eq(controller.state, 'standby', 'state');
});

step('Hey Milo wakes, greeting spoken in en-IN, then listening', () => {
  controller.handleResult('hey milo', true);
  eq(controller.state, 'waking', 'state');
  eq(speaker.spoken, [{ text: 'Hey Lakshmi, how are you? What can I do for you today?', lang: 'en-IN' }], 'greeting spoken');
  speaker.finishCurrent();
  eq(controller.state, 'listening', 'state after greeting');
});

step('interim price query is shown, not sent', () => {
  controller.handleResult('what is the price of mi', false);
  eq(sent, [], 'sent');
  if (!states.some(s => s.state === 'listening' && s.interim === 'what is the price of mi')) throw new Error('interim not surfaced via onState');
});

step('final spoken price query -> thinking -> streamed answer spoken sentence-wise -> listening', () => {
  controller.handleResult('what is the price of milk', true);
  eq(sent, ['what is the price of milk'], 'sent to agent');
  eq(controller.state, 'thinking', 'state');
  controller.handleAgentDelta('Toned milk is ₹27 per pack. ');
  eq(speaker.spoken.at(-1), { text: 'Toned milk is ₹27 per pack.', lang: 'en-IN' }, 'first sentence spoken');
  eq(controller.state, 'speaking', 'state');
  controller.handleAgentDelta('Shall I add one pack to your cart?');
  controller.handleAgentTurnComplete();
  speaker.finishCurrent(); // finishes sentence 1
  eq(speaker.spoken.at(-1)?.text, 'Shall I add one pack to your cart?', 'trailing fragment flushed');
  speaker.finishCurrent(); // finishes sentence 2
  eq(controller.state, 'listening', 'back to listening hands-free');
});

step('spoken order query turn, interrupt during speaking drops queued audio', () => {
  controller.handleResult('order one pack of toned milk', true);
  eq(sent.at(-1), 'order one pack of toned milk', 'order sent');
  controller.handleAgentDelta('Added one pack. Anything else.');
  controller.interrupt();
  eq(controller.state, 'listening', 'state after interrupt');
  if (speaker.stops < 1) throw new Error('speaker.stop not called on interrupt');
  speaker.finishCurrent();
  eq(speaker.spoken.at(-1)?.text, 'Added one pack.', 'queued sentence dropped after interrupt');
});

step('no-speech restarts cap at limit then error state', () => {
  controller.handleRecognizerEnd();
  controller.handleRecognizerEnd();
  eq(controller.state, 'listening', 'still listening under cap');
  controller.handleRecognizerEnd();
  eq(controller.state, 'error', 'error after cap exceeded');
  eq(controller.active, false, 'inactive in error');
});

step('stop() from error/restart returns to idle and ignores late events', () => {
  controller.stop();
  eq(controller.state, 'idle', 'state');
  const starts = recognizer.starts.length;
  controller.handleResult('hey milo', true);
  controller.handleRecognizerEnd();
  eq(recognizer.starts.length, starts, 'no restart after stop');
});

const verdict = failures === 0 ? 'PASS' : 'FAIL';
const report = { harness: 'M5 voice-conversation simulation', voiceSrc, verdict, steps, statesSeen: [...new Set(states.map(s => s.state))] };
if (outPath) { mkdirSync(dirname(outPath), { recursive: true }); writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`); }
console.log(`\nverdict=${verdict} (${steps.length - failures}/${steps.length} steps) states=${report.statesSeen.join('>')}`);
process.exit(failures === 0 ? 0 : 1);
