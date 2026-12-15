#!/usr/bin/env node
// M5 Milo voice E2E preflight: checks the Android device/emulator environment
// and the Milo production contract this harness drives, then writes a JSON
// evidence report. Exit codes: 0 = device layer ready, 2 = environment
// blocked (no adb/device/SDK/KVM), 3 = Milo contract gap in this checkout.
// A blocked preflight is a recorded result, not a harness pass: the device
// flows in flows/ still have to run on real Android hardware/emulator.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// MILO_APP_ROOT lets evidence runs check another checkout's contract read-only.
const appRoot = process.env.MILO_APP_ROOT ?? join(here, '..', '..'); // milk_customer/
const outArg = process.argv.find(a => a.startsWith('--out='));
const outPath = outArg ? outArg.slice('--out='.length) : join(here, 'evidence', 'preflight.json');

function run(cmd, args = []) {
  try {
    return { ok: true, out: execFileSync(cmd, args, { encoding: 'utf8', timeout: 15000 }).trim() };
  } catch (e) {
    return { ok: false, out: `${e.stdout?.toString() ?? ''}${e.stderr?.toString() ?? ''}`.trim() };
  }
}

function read(rel) {
  const p = join(appRoot, rel);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}

const checks = [];
const check = (area, name, pass, detail) => checks.push({ area, name, status: pass ? 'PASS' : 'FAIL', detail });

// --- Android environment -------------------------------------------------
const adb = run('which', ['adb']);
check('env', 'adb on PATH', adb.ok, adb.ok ? adb.out : 'adb not found; install Android platform-tools');
let devices = [];
if (adb.ok) {
  const list = run('adb', ['devices']);
  devices = list.out.split('\n').slice(1).filter(l => /\tdevice$/.test(l)).map(l => l.split('\t')[0]);
  check('env', 'authorized Android device/emulator', devices.length > 0,
    devices.length ? `connected: ${devices.join(', ')}` : 'no authorized device (run: adb devices)');
}
const java = run('java', ['-version']);
check('env', 'Java (SDK/Gradle toolchain)', java.ok, java.ok ? java.out.split('\n')[0] : 'java not found; needed for local APK build/emulator');
check('env', 'ANDROID_HOME set', Boolean(process.env.ANDROID_HOME), process.env.ANDROID_HOME ?? 'unset');
const kvm = run('test', ['-e', '/dev/kvm']);
check('env', '/dev/kvm present (x86 emulator acceleration)', kvm.ok,
  kvm.ok ? '/dev/kvm exists' : 'no /dev/kvm: x86_64 emulator cannot run accelerated on this host');
const maestro = run('which', ['maestro']);
check('env', 'Maestro CLI on PATH', maestro.ok, maestro.ok ? maestro.out : 'maestro not found; see flows/README runbook');
const node = run('node', ['--version']);
check('env', 'Node.js', node.ok, node.out);

// --- Milo production contract (read-only; gaps are reported, not patched) -
const voice = read('src/agent/voice.ts');
check('contract', 'src/agent/voice.ts present', Boolean(voice), voice ? 'present' : 'MISSING at this HEAD (M1/M4 slices land at INT-MILO)');
if (voice) {
  for (const sym of ['VoiceConversationController', 'detectWake', 'speechLocaleFor', 'splitSpeakable', 'DEFAULT_WAKE_WORDS']) {
    check('contract', `voice.ts exports ${sym}`, voice.includes(sym), '');
  }
}
const native = read('src/agent/voice-native.ts');
check('contract', 'src/agent/voice-native.ts present', Boolean(native), native ? 'present' : 'MISSING at this HEAD');
if (native) {
  for (const sym of ['createNativeVoicePorts', 'voiceSupported', 'voiceAccessGranted', 'requestVoiceAccess']) {
    check('contract', `voice-native.ts exports ${sym}`, native.includes(sym), '');
  }
}
const strings = read('src/agent/strings.ts');
for (const key of ['voiceWakeHint', 'voiceListening', 'voiceSpeaking', 'voicePermissionDenied', 'voiceUnsupported', 'miloGreeting']) {
  check('contract', `strings.ts has ${key}`, Boolean(strings?.includes(key)), strings ? '' : 'strings.ts missing');
}
check('contract', 'components/connected/MiloOrb.tsx present', Boolean(read('components/connected/MiloOrb.tsx')), '');
const agent = read('app/agent.tsx');
check('contract', 'app/agent.tsx wires MiloOrb', Boolean(agent?.includes('MiloOrb')), '');
check('contract', 'app/agent.tsx gates voice on permission (toggleVoice)', Boolean(agent?.includes('requestVoiceAccess') && agent?.includes('startStandby')), '');
const appJson = read('app.json');
check('contract', 'app.json registers expo-speech-recognition plugin (mic permission strings)',
  Boolean(appJson?.includes('expo-speech-recognition') && appJson?.includes('microphonePermission')), '');
const pkg = read('package.json');
for (const dep of ['expo-speech-recognition', 'expo-audio', 'expo-speech']) {
  check('contract', `package.json depends on ${dep}`, Boolean(pkg?.includes(`"${dep}"`)), pkg ? '' : 'package.json missing');
}

const envBlocked = checks.some(c => c.area === 'env' && c.status === 'FAIL' && c.name !== '/dev/kvm present (x86 emulator acceleration)');
const contractGap = checks.some(c => c.area === 'contract' && c.status === 'FAIL');
const verdict = contractGap ? 'CONTRACT_GAP' : envBlocked ? 'BLOCKED_ENV' : 'READY';
const report = {
  harness: 'M5 Milo Android voice E2E preflight',
  generatedAt: new Date().toISOString(),
  appRoot,
  verdict,
  connectedDevices: devices,
  checks,
  limits: [
    'Preflight passing does NOT prove on-device speech recognition: emulator images often lack a working SpeechRecognizer, and real mic audio cannot be injected by adb/Maestro.',
    'No real-device result is claimed by this script; device evidence comes from android-voice.sh runs (see README).',
  ],
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
for (const c of checks) console.log(`${c.status} [${c.area}] ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
console.log(`\nverdict=${verdict} evidence=${outPath}`);
process.exit(verdict === 'READY' ? 0 : verdict === 'BLOCKED_ENV' ? 2 : 3);
