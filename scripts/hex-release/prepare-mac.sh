#!/usr/bin/env bash
# Disposable GitHub-hosted Mac only.
set -euo pipefail
[[ "${RUNNER_OS:-}" == macOS && "${GITHUB_ACTIONS:-}" == true ]]
defaults write anomaly.hex DisableUpdates -bool true
brew install -q blackhole-2ch switchaudio-osx
sudo killall coreaudiod
sleep 5
SwitchAudioSource -t output -s "BlackHole 2ch"
SwitchAudioSource -t input -s "BlackHole 2ch"

grant() {
  sudo sqlite3 "$1" "INSERT OR REPLACE INTO access(service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags) VALUES('kTCCService$2','anomaly.hex',0,2,4,1,0,'UNUSED',0);"
}
grant "$HOME/Library/Application Support/com.apple.TCC/TCC.db" Microphone
for service in Accessibility ListenEvent PostEvent; do
  grant "/Library/Application Support/com.apple.TCC/TCC.db" "$service"
done
sudo killall tccd || true

mkdir -p Target.app/Contents/MacOS "$RUNNER_TEMP/target"
swiftc -O target.swift -o Target.app/Contents/MacOS/Target
cat > Target.app/Contents/Info.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>test.dictation.target</string>
  <key>CFBundleName</key><string>Target</string>
  <key>CFBundleExecutable</key><string>Target</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
PLIST
codesign -f -s - Target.app
