# M5 — Milo Android end-to-end voice test harness

Harness for the hands-free Milo voice loop in `milk_customer`
(standby → “Hey Milo” → greeting → listening → spoken query → agent answer
spoken → listening). It contains **no production changes**: it drives the
existing contract in `src/agent/voice.ts` (`VoiceConversationController`),
`src/agent/voice-native.ts` (`createNativeVoicePorts`, `voiceSupported`,
`voiceAccessGranted`, `requestVoiceAccess`), `src/agent/strings.ts` (voice
labels), `components/connected/MiloOrb.tsx`, and `app/agent.tsx`
(`toggleVoice` permission gate + auto-`startStandby`). Contract gaps found
while building this harness are reported below, not patched here.

## Layers

| Layer | Files | Needs | Proves |
|---|---|---|---|
| 0. Preflight | `preflight.mjs` | Node only | Android env (adb/device/Java/SDK/KVM/Maestro) + Milo contract presence in the checkout; writes JSON evidence, exit 0 ready / 2 env-blocked / 3 contract-gap |
| A. Simulated conversation | `voice-conversation.mjs` | Node + app `typescript` (already a devDependency) or Node ≥22.6 | The full acceptance conversation against the real controller with fake recognizer/speaker ports: wake, greeting, interim-vs-final, price query, streamed answer spoken sentence-wise, order turn, interrupt, no-speech cap, stop |
| A′. Jest acceptance scenarios | `voice-conversation.e2e.test.ts` | `pnpm install` (jest-expo) | Same conversation through the **real native ports** with mocked `expo-speech-recognition` / `expo-audio` / `expo-speech` / server speech: state sequence `standby>waking>listening>thinking>speaking>…`, device-TTS fallback when server speech fails, `not-allowed` mid-standby is terminal, wake-with-command dispatch |
| B. Device/emulator | `android-voice.sh` + `flows/*.yaml` | adb, Maestro, dev build, authorized device/emulator, logged-in test account | Real mic-permission dialog flow, orb wake/greeting/listening labels on Android, human-spoken query → agent reply visible + spoken |

Unit/edge coverage of the controller and native port itself lives in
`test/agent-voice.test.ts` (M1/M4 slices); this harness deliberately adds
scenario- and device-level coverage instead of duplicating those cases.

## Run Layer 0/A/A′

```bash
cd milk_customer
node test/e2e/preflight.mjs                       # evidence: test/e2e/evidence/preflight.json
node test/e2e/voice-conversation.mjs              # exit 3 = Milo contract missing at this HEAD
pnpm test test/e2e/voice-conversation.e2e.test.ts # after INT-MILO lands the Milo slices
```

## Run Layer B (Android device or emulator)

Prerequisites:

1. A **development build** (Expo Go lacks `expo-speech-recognition`):
   `npx expo run:android` locally, or `npx eas-cli build --profile development --platform android`.
2. A test account already logged in **with AI-assistant consent accepted** —
   the orb/composer only render then (`app/agent.tsx`); a consent screen means
   the flows stop at the composer assertion, by design.
3. Backend reachable from the device (`EXPO_PUBLIC_API_URL` HTTPS for a
   physical device; the agent + server speech endpoints must answer, though
   TTS falls back to the device voice).
4. Device locale **English** — flow selectors are the en labels from
   `strings.ts` (`Say “Hey Milo” or tap the dot`, `Listening… speak now`,
   `Milo is speaking… tap the orb to interrupt`). Note the voice button and
   the orb share the wake-hint label when idle; tapping either starts the
   same `toggleVoice()` path, so first-match tapping is safe.
5. `maestro` on PATH (https://maestro.mobile.dev) and `adb` with the device
   authorized (`adb devices` shows `device`, not `unauthorized`).

```bash
# Full path: revoke RECORD_AUDIO -> permission dialog flow -> wake flow ->
# PAUSE for a human to speak -> after-spoken flow -> screenshots/logcat/UI dump
test/e2e/android-voice.sh --apk path/to/dev.apk
# Optional: --deny-flow  (permission-denied error path)
# Optional: --skip-spoken (records the spoken step as untested instead of pausing)
```

Emulator note: use a **Play Store** system image. AOSP images often have no
working `SpeechRecognizer` at all; with `-microphone`/host-audio passthrough
a human must still speak (or play audio at the host mic) — adb/Maestro have
no mic-audio injection API, and the emulator console cannot synthesize a
recognizer result. Spoken-audio verification is therefore a human step in
this harness: the runner pauses, you speak `Hey Milo, what is the price of
milk?`, and the evidence screenshot/UI dump + listening-label assertion is
checked afterwards. Milo’s spoken output likewise cannot be asserted by
Maestro; the operator confirms it by ear and the reply text is captured in
the screenshot/UI dump.

## Evidence recorded with this harness (2026-12-15, this VM)

`evidence/2026-12-15-vm-run/`:

- `preflight-main-disk.json/.txt` — contract **PASS on every Milo check**
  against the Milo code present in the main worktree; environment
  **BLOCKED_ENV** (no adb, no Java, no `ANDROID_HOME`, no `/dev/kvm`, no
  Maestro on this VM), verdict `BLOCKED_ENV`.
- `preflight-base.*` / `simulation-base.*` — at base HEAD `625d992` the Milo
  slices are absent (they exist only as uncommitted work in the main
  worktree / sibling M1–M4 worktrees), so both correctly report
  `CONTRACT_GAP` (exit 3). This is the harness working as designed; the gap
  closes at INT-MILO integration, which is also where Layer B can first be
  run against a merged build.
- `simulation-main-disk.*` — Layer A **PASS 9/9** against the real
  `VoiceConversationController` from the main-worktree Milo code (loaded
  read-only via `MILO_VOICE_SRC`/`MILO_TSC_PATH`; nothing copied into this
  branch, main worktree verified byte-unchanged afterwards).
- `jest-e2e-main-disk.txt` — Layer A′ **3/3 PASS** run the same read-only
  way (transient copy into the main worktree’s `test/`, removed immediately;
  `git status` before/after identical). `tsc --noEmit` and `eslint` on that
  copy: exit 0.
- `device-attempt/` — `android-voice.sh` correctly exits 2
  (`missing prerequisite: adb`) instead of fabricating a device run.

## Explicit limits — NOT tested by this harness run

- **No real-device or emulator run happened** (no adb/SDK/KVM on this VM).
  Layer B flows are written against the production accessibility labels and
  the Android 13+ permission dialog (“While using the app”; older Android
  shows “Allow”), but they are **unexecuted** until run on a device/emulator
  via `android-voice.sh`. Maestro YAML was not machine-parsed on this VM
  (no YAML parser available); Maestro validates it at run time.
- No real microphone audio, speech recognition, or TTS playback has been
  exercised end-to-end on Android by M5 (Layers A/A′ mock the native
  modules; the M1 slice covers native event mapping under the same mocks).
- Server-side STT/TTS endpoints, the muse-ember-1.1 middle-model turn, and
  backend agent correctness are out of scope here (M2/M3/integration gates);
  Layer B only needs them reachable.
- Hindi/Telugu wake words and labels are covered at controller level by
  M1’s tests; the device flows are en-only because `agentStrings()` currently
  always returns the en dictionary (pre-existing production behaviour,
  noted here as a contract observation, not changed by M5).
