#!/bin/bash
# Says "ok" or "WRONG" for each step, with a picture and the words on the screen.
set -u
mkdir -p shots; bad=0; n=0
say() { if [ "$1" = 0 ]; then echo "ok    $2"; else echo "WRONG $2"; bad=1; fi; }
words() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml | tr '>' '\n' | grep -oE '(text|content-desc)="[^"]+"' | sort -u; }
look() { n=$((n + 1)); adb exec-out screencap -p > "shots/$n-$1.png"; words > "shots/$n-$1.txt"; echo "--- $1"; head -40 "shots/$n-$1.txt"; }
# Taps the middle of what has these words.
tap() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
  local at; at=$(adb shell cat /sdcard/ui.xml | tr '>' '\n' | grep -iE "(text|content-desc)=\"[^\"]*$1[^\"]*\"" | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | tail -1 | grep -oE '[0-9]+' | tr '\n' ' ')
  [ -n "$at" ] || return 1
  set -- $at; adb shell input tap $((($1 + $3) / 2)) $((($2 + $4) / 2)); sleep 3
}
told() { adb shell dumpsys notification --noredact | grep -c "A chat needs you"; }
send() { curl -fsS -H "Title: A chat needs you" -H "Priority: high" -H "Click: http://10.0.2.2:2586/v1/health?chat=made-up" -d "Tap to open it" "http://127.0.0.1:2586/alerts$1"; }

cat > server.yml <<'Y'
base-url: http://10.0.2.2:2586
listen-http: 0.0.0.0:2586
cache-file: /tmp/cache.db
Y
./server/ntfy serve --config server.yml > shots/server.log 2>&1 &
sleep 3; curl -fsS http://127.0.0.1:2586/v1/health; say $? "the server answers"
adb install -g ntfy.apk >/dev/null 2>&1 || adb install ntfy.apk
# As a person gets it from the store: nothing is allowed yet.
adb shell pm revoke io.heckel.ntfy android.permission.POST_NOTIFICATIONS 2>/dev/null
adb shell am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "'ntfy://10.0.2.2:2586/alerts?secure=false'"; sleep 8
look link-opened
for try in 1 2 3; do tap "^Allow$|\"Allow\"|Allow" && echo "      tapped Allow" ; look "after-asking-$try"; adb shell dumpsys package io.heckel.ntfy | grep -q "POST_NOTIFICATIONS: granted=true" && break; done
adb shell dumpsys package io.heckel.ntfy | grep -q "POST_NOTIFICATIONS: granted=true"; say $? "notifications are allowed by a tap"
adb shell am start -n io.heckel.ntfy/.ui.MainActivity >/dev/null 2>&1; sleep 4; look the-list
grep -qi "alerts" "shots/$n-the-list.txt"; say $? "the link alone has subscribed"
if tap "Fix now"; then look battery-asked; tap "Allow" ; look battery-allowed; else echo "note  no battery warning here"; fi

adb shell input keyevent KEYCODE_HOME; adb shell input keyevent KEYCODE_SLEEP; sleep 2
start=$(date +%s); send /made-up-1 >/dev/null
for i in $(seq 30); do [ "$(told)" -gt 0 ] && break; sleep 1; done
[ "$(told)" -gt 0 ]; say $? "with the screen off it arrives, after $(($(date +%s) - start)) s"
adb shell input keyevent KEYCODE_WAKEUP; sleep 2; look locked-screen
adb shell wm dismiss-keyguard; sleep 2; adb shell cmd statusbar expand-notifications; sleep 2; look drawer
tap "A chat needs you"; sleep 4; look after-the-tap
adb shell dumpsys activity activities | grep -m3 "10.0.2.2:2586/v1/health"; say $? "a tap opens the address"

send /made-up-2 >/dev/null; sleep 5; before=$(told)
curl -fsS -X DELETE http://127.0.0.1:2586/alerts/made-up-2 >/dev/null; say $? "the server takes it back"
sleep 6; echo "      shown before $before, after $(told)"
[ "$before" -gt 0 ] && [ "$(told)" = 0 ]; say $? "and it goes from the phone"
grep -hc "granted" /dev/null; echo "ended"; exit $bad
