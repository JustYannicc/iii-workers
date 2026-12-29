#!/bin/bash
# Says "ok" or "WRONG" for each step, with a picture and the words on the screen.
set -u
mkdir -p shots; bad=0; n=0; APP=io.heckel.ntfy; CHAT='http://10.0.2.2:8099/#/chat/main%201'
say() { if [ "$1" = 0 ]; then echo "ok    $2"; else echo "WRONG $2"; bad=1; fi; }
screen() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml 2>/dev/null | tr '>' '\n'; }
look() { n=$((n + 1)); adb exec-out screencap -p > "shots/$n-$1.png"; screen | grep -oE '(text|content-desc)="[^"]+"' | sort -u > "shots/$n-$1.txt"; echo "--- $1"; head -40 "shots/$n-$1.txt"; }
# Taps what has exactly these words, so that "Allow" is never "Don't allow".
tap() {
  local at; at=$(screen | grep -iE "(text|content-desc)=\"($1)\"" | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | head -1 | grep -oE '[0-9]+' | tr '\n' ' ')
  [ -n "$at" ] || return 1
  set -- $at; adb shell input tap $((($1 + $3) / 2)) $((($2 + $4) / 2)); sleep 3
}
front() { adb shell dumpsys window | grep -m1 mCurrentFocus; }
allowed() { adb shell dumpsys package $APP | grep -q "POST_NOTIFICATIONS: granted=true"; }
told() { adb shell dumpsys notification --noredact | grep -c "A chat needs you"; }
arrives() { for _ in $(seq 30); do [ "$(told)" -gt 0 ] && return 0; sleep 1; done; return 1; }
gone() { for _ in $(seq 15); do [ "$(told)" = 0 ] && return 0; sleep 1; done; return 1; }
# As the relay publishes and takes back: JSON at the start, and a delete by the message's own id.
send() { curl -fsS -d "{\"topic\":\"alerts\",\"title\":\"A chat needs you\",\"message\":\"It waits for your answer in iii.\",\"priority\":4,\"click\":\"$CHAT\"}" http://127.0.0.1:2586/ | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])'; }
take_back() { curl -fsS -X DELETE "http://127.0.0.1:2586/alerts/$1" >/dev/null; }

printf 'base-url: http://10.0.2.2:2586\nlisten-http: 127.0.0.1:2587\ncache-file: /tmp/cache.db\n' > server.yml
./server/ntfy serve --config server.yml > shots/server.log 2>&1 &
python3 .github/phone/desk.py shots > shots/desk.log 2>&1 &
sleep 3; curl -fsS http://127.0.0.1:2586/v1/health && curl -fsS http://127.0.0.1:8099/setup | grep -q Subscribe; say $? "the servers answer"
# Our own checks go through the same door: only what comes from the phone counts.
: > shots/headers.txt
adb install ntfy.apk; say $? "the app is installed, with nothing allowed"
# Chrome without its welcome pages.
adb shell 'echo "chrome --disable-fre --no-first-run --no-default-browser-check" > /data/local/tmp/chrome-command-line'
adb shell am set-debug-app --persistent com.android.chrome; adb shell pm grant com.android.chrome android.permission.POST_NOTIFICATIONS 2>/dev/null

echo "=== 1. the first tap, in Chrome"
adb shell am start -a android.intent.action.VIEW -d http://10.0.2.2:8099/setup com.android.chrome >/dev/null; sleep 12; look setup-in-chrome
size=$(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1); adb shell input tap $((${size%x*} / 2)) $((${size#*x} / 2)); sleep 8
look after-the-link; front; front | grep -q $APP; say $? "the link opens the app"
grep -q "10.0.2.2:2586/alerts" "shots/$n-after-the-link.txt"; say $? "and it has subscribed, without asking for an account"
allowed; echo "      allowed to notify already: $([ $? = 0 ] && echo yes || echo no)"

echo "=== 2. back to the list, where Android asks"
tap "Navigate up"; look back-to-the-list
tap "Allow"; allowed; say $? "one step back it asks, and Allow is enough"
if ! allowed; then adb shell am start -n $APP/.ui.MainActivity >/dev/null; sleep 4; look opened-by-its-icon; tap "Allow"; allowed; say $? "opened by its icon it asks"; fi
look the-list
if tap "Fix now"; then look battery-asked; tap "Allow"; look battery-allowed; adb shell dumpsys deviceidle whitelist | grep -q $APP; say $? "it may run in the background"; else echo "note  no battery warning"; fi

ring() { # name of the case
  adb shell input keyevent KEYCODE_HOME; adb shell input keyevent KEYCODE_SLEEP; sleep 2
  local start; start=$(date +%s); id=$(send)
  arrives; say $? "$1: with the screen off it arrives, after $(($(date +%s) - start)) s"
  adb shell input keyevent KEYCODE_WAKEUP; sleep 2
}
open_it() { # name of the case
  adb shell wm dismiss-keyguard; sleep 2; adb shell cmd statusbar expand-notifications; sleep 2; look "drawer-$1"
  : > shots/seen.txt; tap "A chat needs you"; sleep 8; look "after-the-tap-$1"; cat shots/seen.txt
  grep -qF " $CHAT" shots/seen.txt; say $? "$1: the tap opens the chat's address, whole"
  cp shots/seen.txt "shots/seen-$1.txt"
}
echo "=== 3. a chat's address, with Chrome closed"
adb shell am force-stop com.android.chrome; ring closed; look locked-screen; open_it closed
echo "=== 4. the same, with that page open already"
ring open; open_it open
echo "      page before: $(tail -1 shots/seen-closed.txt | cut -d' ' -f2), after: $(tail -1 shots/seen-open.txt | cut -d' ' -f2) (the same one, or a new one)"

echo "=== 5. taken back"
adb shell input keyevent KEYCODE_HOME; id=$(send); arrives; say $? "one more arrives"
take_back "$id"; gone; say $? "taken back, it goes from the phone"

echo "=== 6. over a WebSocket"
cp shots/headers.txt shots/headers-before-websocket.txt
adb shell am start -n $APP/.ui.MainActivity >/dev/null; sleep 4; look the-list-again
if tap "Enable now"; then sleep 5; look websocket-on; tap "Yes|OK|Restart|Enable"; sleep 8; fi
grep -qi "upgrade: websocket" shots/headers.txt; say $? "the app has connected by WebSocket"
ring websocket

echo "=== what the app sends"
python3 - <<'P'
import re, sys
heads = [h for h in open("shots/headers.txt").read().split("\n\n") if h.strip()]
app = [h for h in heads if re.search(r"^user-agent: ntfy/", h, re.I | re.M)]
print(len(heads), "requests,", len(app), "of the app; the others are this script's")
shown = set()
for head in app:
    first = head.splitlines()[0]
    kind = "websocket" if "upgrade: websocket" in head.lower() else re.sub(r"\?.*| HTTP.*", "", first)
    if kind not in shown:
        shown.add(kind); print(f"--- {kind}\n{head}")
never = {"origin", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "cookie", "referer"}
found = {line.split(":")[0].lower() for h in app for line in h.splitlines()[1:]} & never
print("WRONG headers the relay refuses: " + ", ".join(sorted(found)) if found else "ok    none of the six headers the relay refuses")
sys.exit(1 if found or not app else 0)
P
[ $? = 0 ] || bad=1
echo "ended"; exit $bad
