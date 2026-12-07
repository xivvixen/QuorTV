#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ADB_BIN="${ADB_BIN:-$(command -v adb || echo "${ANDROID_HOME:-/opt/android-sdk}/platform-tools/adb")}"
ADB_TARGET="${1:-127.0.0.1:5555}"
APK_PATH="${APK_PATH:-${REPO_ROOT}/dist/tvbox-android-bridge.apk}"

if [ ! -f "$APK_PATH" ]; then
  echo "APK not found: $APK_PATH" >&2
  exit 1
fi

echo "[1/4] Connecting to ReDroid ADB at $ADB_TARGET..."
"$ADB_BIN" connect "$ADB_TARGET"
"$ADB_BIN" -s "$ADB_TARGET" wait-for-device

for i in $(seq 1 40); do
  booted=$("$ADB_BIN" -s "$ADB_TARGET" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  if [ "$booted" = "1" ]; then
    break
  fi
  sleep 2
done

echo "[2/4] Installing tvbox-android-bridge.apk (arm64-v8a)..."
"$ADB_BIN" -s "$ADB_TARGET" install -r -g --abi arm64-v8a "$APK_PATH" \
  || "$ADB_BIN" -s "$ADB_TARGET" install -r -g "$APK_PATH"

echo "[3/4] Starting BridgeService (:9966 & :9978)..."
"$ADB_BIN" -s "$ADB_TARGET" shell am force-stop com.lunatv.tvboxbridge 2>/dev/null || true
"$ADB_BIN" -s "$ADB_TARGET" shell am start-foreground-service -n com.quortv.bridge/.BridgeService \
  || "$ADB_BIN" -s "$ADB_TARGET" shell am start -n com.quortv.bridge/.MainActivity

"$ADB_BIN" -s "$ADB_TARGET" forward tcp:9966 tcp:9966
"$ADB_BIN" -s "$ADB_TARGET" forward tcp:9978 tcp:9978

echo "[4/4] Verifying http://127.0.0.1:9966/health..."
sleep 2
curl -fsS http://127.0.0.1:9966/health
echo ""
