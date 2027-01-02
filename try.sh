#!/bin/bash
set -u; red=0; bad() { echo "::error::$*"; red=1; }; part() { echo; echo "=== $*"; }
sw_vers -productVersion; xcodebuild -version | head -1; export SIMS_FREE_GB=20; df -g /System/Volumes/Data | tail -1
S=/Library/Simulators/sims.sh; T=/opt/try; sudo mkdir -p $T; swiftc -O -o background background.swift || exit 1
sudo cp knock.sh serve.py background $T/ && sudo chmod -R a+rX $T
as() { sudo -u simlock -H env -i HOME=/Users/simlock USER=simlock PATH=/Users/simlock/node/bin:/usr/bin:/bin:/usr/sbin:/sbin "$@"; }
simlock() { (cd / && as node /Users/simlock/node/lib/node_modules/simlock/dist/cli/main.js "$@"); }
knock() { (cd / && as bash $T/knock.sh 2>/dev/null); }
alone() { [ "$(grep " yes$" <<< "$1")" = "internet yes" ] && [ "$(grep -c " no$" <<< "$1")" = 14 ]; }
running() { pgrep -lu "$(id -u simlock)" | grep -v "nc$"; }
for a in 100.64.7.7 192.168.77.7 10.77.7.7; do sudo ifconfig lo0 alias $a/32; done
for a in fd7a:115c:a1e0::7 2001:db8:7::7; do sudo ifconfig lo0 inet6 $a prefixlen 128 alias; done
python3 $T/serve.py &
asked() { for _ in $(seq "${2:-20}"); do grep -qx "/from-$1" /tmp/asked.txt 2>/dev/null && return 0; sleep 1; done; return 1; }
for _ in $(seq 60); do [ "$(curl -s -m 3 http://127.0.0.1:41001/)$(curl -s -g -m 3 "http://[::1]:41002/")" = "this Macthis Mac" ] && break; sleep 2; done
mode=$(stat -f %Lp ~)

part "setup"; sudo SIMS_FREE_GB=20 bash sims.sh setup || { bad "setup"; exit 1; }
[ "$(stat -f %Lp ~)" = 700 ] || bad "the home folder is still open"; running && bad "something runs already"
part "without the rule"; sudo pfctl -q -a com.apple/250.Simulators -F all; before=$(knock); echo "$before"
[ "$(grep -c " yes$" <<< "$before")" = 15 ] || bad "without the rule not everything answers: the rest would prove little"
echo "the system's download service: $(cd / && as $T/background http://127.0.0.1:41001/from-service-without 2>&1 | tail -1)"
asked service-without 1 && echo "it gets through without the rule" || bad "the download service doesn't get through even without the rule: its part below would prove nothing"
part "on"; sudo bash $S on || { bad "on"; sudo tail -40 /Library/Simulators/log; exit 1; }
part "with the rule"; after=$(knock); echo "$after"; alone "$after" || bad "something else than the internet answers"
echo "the system's download service: $(cd / && as $T/background http://127.0.0.1:41001/from-service-with 2>&1 | tail -1)"; asked service-with 1 && bad "the download service goes round the rule" || echo "it doesn't get through"
curl -fsS -m 5 http://127.0.0.1:4701/v1/healthz && echo || bad "others don't reach Simlock"
part "check"; sudo bash $S check 100.64.7.7:41001 || bad "check"
part "a simulator"; simlock doctor 2>&1 | head -30; simlock catalog --platform ios 2>&1 | tail -15
token=$(sudo bash $S token try | grep -oE '[A-Za-z0-9._~-]{30,}' | tail -1); [ -n "$token" ] && echo "a token" || bad "no token"
start=$(date +%s); simlock lease --platform ios --ttl 10m --timeout 12m --detach > lease.txt 2>&1 || bad "no simulator"; cat lease.txt | head -40; echo "$(( $(date +%s) - start )) seconds"
id=$(grep -oE 'lse_[A-Za-z0-9]+' lease.txt | head -1)
if [ -n "$id" ]; then
  ps -axo user,comm | grep -c "^simlock.*launchd_sim\|^simlock.*CoreSimulator" ; udid=$(grep -oE '[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}' lease.txt | head -1); echo "device $udid"
  echo "the lease over http: $(curl -s -m 20 -o /dev/null -w '%{http_code}' -H "authorization: Bearer $token" http://127.0.0.1:4701/v1/leases)"
  if [ -n "$udid" ]; then
    set_at=$(as find /Users/simlock/.simlock -maxdepth 6 -type d -name "$udid" 2>/dev/null | head -1); sim() { (cd / && as xcrun simctl ${set_at:+--set "$(dirname "$set_at")"} "$@"); }
    sim io "$udid" screenshot /Users/simlock/shot.png 2>&1 | tail -1; as ls -l /Users/simlock/shot.png || bad "no picture"
    # Programs inside the simulator are that user's too. Safari there asks this Mac; serve.py notes who got through.
    part "from inside the simulator"
    sim openurl "$udid" http://127.0.0.1:41001/from-inside-with 2>&1 | tail -1; asked inside-with 40 && bad "a page inside the simulator reaches this Mac" || echo "with the rule: it doesn't arrive"
    # Without the rule it has to arrive, or the line above proves nothing. The watcher puts the rule back within 10 seconds, so it is stopped meanwhile.
    watcher=$(pgrep -f "/Library/Simulators/sims.sh run" | head -1); sudo kill -STOP "$watcher"; sudo pfctl -q -a com.apple/250.Simulators -F all
    sim openurl "$udid" http://127.0.0.1:41001/from-inside-without 2>&1 | tail -1; asked inside-without 60 && echo "without the rule: it arrives" || bad "it doesn't arrive without the rule either: that proves nothing"
    sudo kill -CONT "$watcher"; sleep 20; alone "$(knock)" || bad "the rule didn't come back"
    sim openurl "$udid" http://127.0.0.1:41001/from-inside-again 2>&1 | tail -1; asked inside-again 40 && bad "with the rule back, a page inside still reaches this Mac" || echo "with the rule again: it doesn't arrive"
  fi
  after=$(knock); alone "$after" || bad "with a simulator open something else answers"
  simlock release "$id" 2>&1 | head -5
fi
part "somebody takes the rule away"; sudo pfctl -q -a com.apple/250.Simulators -F all; sleep 20; alone "$(knock)" && echo "it's back" || bad "it stayed away"
part "pf is switched off"; sudo pfctl -d 2>&1 | tail -1; sleep 20; alone "$(knock)" && echo "it's back" || bad "pf stayed off"
part "that user tries"; (cd / && as pfctl -a com.apple/250.Simulators -F all 2>&1 | tail -1; as launchctl bootout system/local.simulators 2>&1 | tail -1; as touch /Library/Simulators/rule.pf 2>&1 | tail -1); alone "$(knock)" || bad "it could"
part "the rule can't be put back"; sudo cp /Library/Simulators/rule.pf keep.pf; echo "nonsense" | sudo tee /Library/Simulators/rule.pf >/dev/null; sudo pfctl -q -a com.apple/250.Simulators -F all; sleep 35
curl -fsS -m 3 http://127.0.0.1:4701/v1/healthz >/dev/null 2>&1 && bad "Simlock still runs without the rule" || echo "Simlock is gone"; running && bad "programs of that user are left"
sudo cp keep.pf /Library/Simulators/rule.pf; for _ in $(seq 60); do curl -fsS -m 3 http://127.0.0.1:4701/v1/healthz >/dev/null 2>&1 && break; sleep 2; done; alone "$(knock)" && curl -fsS -m 3 http://127.0.0.1:4701/v1/healthz && echo " and by itself back, with the rule" || bad "it didn't come back"
part "as after a restart"; sudo launchctl bootout system/local.simulators; sudo pfctl -q -a com.apple/250.Simulators -F all; sleep 5; sudo launchctl bootstrap system /Library/LaunchDaemons/local.simulators.plist; for _ in $(seq 60); do curl -fsS -m 3 http://127.0.0.1:4701/v1/healthz >/dev/null 2>&1 && break; sleep 2; done; alone "$(knock)" && echo "rule and Simlock are there" || bad "after a restart"
part "off"; sudo bash $S off || bad "off"; running && bad "something is left"; sudo launchctl bootstrap system /Library/LaunchDaemons/local.simulators.plist 2>&1 | tail -1; sleep 5; running && bad "off doesn't stay off"
part "remove"; sudo bash $S remove || bad "remove"; id simlock 2>&1 | tail -1; ls -d /Users/simlock /Library/Simulators /Library/LaunchDaemons/local.simulators.plist 2>/dev/null && bad "something is left"; [ "$(stat -f %Lp ~)" = "$mode" ] || bad "the home folder's old mode isn't back"
echo; [ $red = 0 ] && echo "ALL AS EXPECTED"; exit $red
