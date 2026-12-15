#!/usr/bin/env bash
# M5 Android device/emulator runner for the Milo voice E2E flows.
# Requires: adb + an authorized device (or emulator), Maestro CLI, a dev
# build of milk_customer installed, and a test account already logged in
# with AI-assistant consent accepted. See README.md for the full runbook,
# the spoken-audio limitation, and what counts as evidence.
#
# Usage:
#   test/e2e/android-voice.sh [--apk PATH] [--serial ID] [--deny-flow]
#                             [--skip-spoken] [--evidence-dir DIR]
# Exit: 0 all run steps passed, 1 a step failed, 2 prerequisite missing.
set -u

PKG="com.dairydirect.app"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APK="" ; DENY=0 ; SPOKEN=1 ; EVIDENCE_DIR=""
[ -n "${ANDROID_SERIAL:-}" ] && SERIAL="$ANDROID_SERIAL" || SERIAL=""

while [ $# -gt 0 ]; do
  case "$1" in
    --apk) APK="$2"; shift 2 ;;
    --serial) SERIAL="$2"; shift 2 ;;
    --deny-flow) DENY=1; shift ;;
    --skip-spoken) SPOKEN=0; shift ;;
    --evidence-dir) EVIDENCE_DIR="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

STAMP="$(date +%Y%m%d-%H%M%S)"
: "${EVIDENCE_DIR:=$HERE/evidence/device-$STAMP}"
mkdir -p "$EVIDENCE_DIR/flows"
LOG="$EVIDENCE_DIR/run.log"
exec > >(tee -a "$LOG") 2>&1

log() { echo "[m5] $*"; }
fail() { log "FAIL: $*"; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || { log "missing prerequisite: $1"; exit 2; }; }

need adb
need maestro
ADB=(adb); [ -n "$SERIAL" ] && ADB=(adb -s "$SERIAL")

STATE="$("${ADB[@]}" get-state 2>/dev/null || true)"
[ "$STATE" = "device" ] || fail "no authorized device (adb get-state='$STATE'); run test/e2e/preflight.mjs"
log "device: $("${ADB[@]}" shell getprop ro.product.model | tr -d '\r')"

if [ -n "$APK" ]; then
  [ -f "$APK" ] || fail "apk not found: $APK"
  log "installing $APK"
  "${ADB[@]}" install -r "$APK" || fail "adb install failed"
fi
"${ADB[@]}" shell pm path "$PKG" >/dev/null 2>&1 || fail "$PKG not installed; build/install a development build first (see README)"

shot() { "${ADB[@]}" exec-out screencap -p > "$EVIDENCE_DIR/$1.png" 2>/dev/null || true; }
dumpstate() {
  log "--- appops RECORD_AUDIO ---"
  "${ADB[@]}" shell appops get "$PKG" RECORD_AUDIO || true
  log "--- permission dump ---"
  "${ADB[@]}" shell dumpsys package "$PKG" | grep -A2 -i "RECORD_AUDIO" || true
}
maestro_run() {
  local flow="$1" name="$2"
  log "maestro: $name"
  local margs=(maestro)
  [ -n "$SERIAL" ] && margs+=(--device "$SERIAL")
  margs+=(test --format JUNIT --output "$EVIDENCE_DIR/flows/$name.xml" "$HERE/flows/$flow")
  "${margs[@]}" || { shot "fail-$name"; fail "maestro flow failed: $name (screenshot fail-$name.png, junit flows/$name.xml)"; }
}

# Fresh permission state so flow 1 exercises the real OS request dialog.
"${ADB[@]}" shell pm revoke "$PKG" RECORD_AUDIO >/dev/null 2>&1 || true

if [ "$DENY" = 1 ]; then
  maestro_run milo-voice-permission-denied.yaml permission-denied
  shot permission-denied
  log "denied path verified: production voicePermissionDenied error shown, standby not started"
else
  maestro_run milo-voice-permission.yaml permission
  shot permission-granted
  dumpstate

  maestro_run milo-voice-wake.yaml wake
  shot wake-listening

  if [ "$SPOKEN" = 1 ]; then
    log "ACTION NEEDED: with the app on the agent screen in Listening state, speak slowly:"
    log "  'Hey Milo, what is the price of milk?'  (or just the query if already listening)"
    log "Wait for Milo to finish speaking, then press Enter."
    read -r _ || true
  else
    log "spoken step skipped (--skip-spoken): recorded as UNTESTED spoken-audio gap"
  fi
  maestro_run milo-voice-after-spoken.yaml after-spoken
  "${ADB[@]}" shell uiautomator dump /sdcard/m5-window.xml >/dev/null 2>&1 || true
  "${ADB[@]:0:2}" pull /sdcard/m5-window.xml "$EVIDENCE_DIR/uiautomator-after-spoken.xml" >/dev/null 2>&1 || true
fi

log "--- logcat (speech/agent excerpt) ---"
"${ADB[@]}" logcat -d | grep -iE "speech|recogn|expo.*(audio|speech)|milo" | tail -n 200 >> "$EVIDENCE_DIR/logcat-excerpt.txt" || true
cat "$EVIDENCE_DIR/logcat-excerpt.txt" || true
shot final
log "evidence written to $EVIDENCE_DIR"
log "MANUAL CHECK REQUIRED: confirm from final.png / uiautomator dump that the assistant's"
log "textual reply to the spoken query is visible and Milo spoke it (audio is not assertable by adb/Maestro)."
exit 0
