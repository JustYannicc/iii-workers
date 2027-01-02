#!/bin/bash
set -u; red=0; bad() { echo "::error::$*"; red=1; }; part() { echo; echo "=== $*"; }
sw_vers -productVersion; xcodebuild -version | head -1; export SIMS_FREE_GB=20; df -g /System/Volumes/Data | tail -1
S=/Library/Simulators/sims.sh; T=/opt/try; sudo mkdir -p $T; swiftc -O -o background background.swift || exit 1
sudo cp knock.sh serve.py background $T/ && sudo chmod -R a+rX $T
# As a job of launchd, like Simlock itself: a program started from this session could ask this user's own services.
sys() {
  local d code=1 name="local.try.$RANDOM$RANDOM"; d=$(sudo mktemp -d $T/job.XXXXXX)
  { printf '%q ' "$@"; echo; } | sudo tee "$d/run" > /dev/null
  echo "bash $d/run > $d/said 2>&1 < /dev/null; echo \$? > $d/code" | sudo tee "$d/wrap" > /dev/null
  printf '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>%s</string><key>RunAtLoad</key><true/><key>ProgramArguments</key><array><string>/bin/bash</string><string>%s/wrap</string></array></dict></plist>' "$name" "$d" | sudo tee "$d/job.plist" > /dev/null
  sudo launchctl bootstrap system "$d/job.plist"
  for _ in $(seq 1800); do sudo test -f "$d/code" && break; sleep 0.5; done
  sudo cat "$d/said"; code=$(sudo cat "$d/code" 2>/dev/null || echo 1); sudo launchctl bootout "system/$name" 2>/dev/null; return "$code"
}
as() { sys sudo -u simlock -H env -i HOME=/Users/simlock USER=simlock PATH=/usr/bin:/bin:/usr/sbin:/sbin:/Users/simlock/node/bin "$@"; }
simlock() { as node /Users/simlock/node/lib/node_modules/simlock/dist/cli/main.js "$@"; }
knock() { as bash -c "bash $T/knock.sh 2>/dev/null"; }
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
asked service-without 5 && echo "it gets through without the rule" || bad "the download service doesn't get through even without the rule: its part below would prove nothing"
ways="player-X.m4a web-X/ port-41445 port-41049 print-X"
others() { # More ways macOS may go for a program: its player, a web folder, a Windows share and NFS (both opened by the kernel).
  rm -f /tmp/asked.txt; : > $1.txt; local at=/Users/simlock/mount to; as mkdir -p $at; soon() { (cd / && as perl -e 'alarm 12; exec @ARGV' "$@" 2>&1 | tail -1); }
  soon $T/background "http://127.0.0.1:41001/from-player-$1.m4a" media; soon mount_webdav -S "http://127.0.0.1:41001/from-web-$1/" $at
  soon mount_smbfs -N //guest@10.77.7.7:41445/x $at; soon mount_nfs -o tcp,nfsvers=3,port=41049,mountport=41049,soft,retrycnt=0 10.77.7.7:/x $at
  sed "s/WHICH/$1/" printer.test | sudo tee $T/printer.test > /dev/null; sudo chmod 644 $T/printer.test
  for to in ipp://localhost/ ipp://%2Fprivate%2Fvar%2Frun%2Fcupsd/; do soon ipptool -tv $to $T/printer.test; done; soon lp -h /private/var/run/cupsd -d "try_$1" /etc/hosts
  for w in $ways; do asked "${w/X/$1}" 5 && echo "$w" >> $1.txt; done; (cd / && as umount -f $at 2>/dev/null); true; }
# Printing is shut by an entry of its own on the service's socket, not by the rule: take it away for this part, and lay somebody else's in front.
P=/private/var/run/cupsd; lpstat -r; sudo chmod -N $P; sudo chmod +a "nobody deny write" $P; ls -le $P
others without; echo "ways that work without the rule: $(tr '\n' ' ' < without.txt)"
part "on"; sudo bash $S on || { bad "on"; sudo tail -40 /Library/Simulators/log; exit 1; }
part "with the rule"; after=$(knock); echo "$after"; alone "$after" || bad "something else than the internet answers"
echo "the system's download service: $(cd / && as $T/background http://127.0.0.1:41001/from-service-with 2>&1 | tail -1)"; asked service-with 5 && bad "the download service goes round the rule" || echo "it doesn't get through"
ls -le $P; others with; for w in $ways; do
  if grep -qxF "$w" with.txt; then bad "$w goes round the rule"; elif grep -qxF "$w" without.txt; then echo "$w: closed by the rule"; else echo "$w: SHOWS NOTHING, it didn't get through without the rule either"; fi; done
part "other users of this Mac"
may() { (cd / && sudo -u "$1" curl -s -m 5 "http://$2:41001/"); }
for u in _www _nsurlsessiond nobody; do for a in 127.0.0.1 100.64.7.7 192.168.77.7; do [ -z "$(may $u $a)" ] && echo "$u $a: refused" || bad "$u reaches $a"; done; done
(cd / && sudo -u _www curl -s -o /dev/null -m 20 https://example.com/) && echo "_www: the internet" || bad "_www has no internet any more"
for u in "$(id -un)" _coreaudiod; do for a in 127.0.0.1 100.64.7.7 192.168.77.7; do [ "$(may $u $a)" = "this Mac" ] && echo "$u $a: as before" || bad "$u doesn't reach $a any more"; done; done
[ "$(may root 127.0.0.1)" = "this Mac" ] && echo "root 127.0.0.1: as before" || bad "root doesn't reach this Mac any more"; for a in 100.64.7.7 192.168.77.7; do [ -z "$(may root $a)" ] && echo "root $a: refused" || bad "root reaches $a"; done
(cd / && sudo curl -s -o /dev/null -m 20 https://example.com/) && echo "root: the internet" || bad "root has no internet any more"
sudo python3 $T/serve.py root & sleep 3
for a in 100.64.7.7 192.168.77.7; do [ "$(curl -s -m 5 --interface $a http://10.77.7.7:41003/)" = "this Mac" ] && echo "root's service, asked from $a: answers" || bad "nobody at $a reaches a service of root's any more"; done
from() { sudo python3 -c "
import socket,sys
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.bind(('',int(sys.argv[1]))); s.settimeout(3); s.sendto(b'x',('192.168.77.7',41003)); print(s.recv(64).decode())" "$1" 2>/dev/null; }
[ "$(from 41641)" = "this Mac" ] && echo "Tailscale's port: as before" || bad "Tailscale's port is closed"; [ -z "$(from 41642)" ] && echo "another port of root: refused" || bad "root sends from any port"
curl -fsS -m 5 http://127.0.0.1:4701/v1/healthz && echo || bad "others don't reach Simlock"
part "check"; sudo bash $S check 100.64.7.7:41001 || bad "check"
part "that user has changed Simlock and left programs, and the owner asks"
M=/Users/simlock/node/lib/node_modules/simlock/dist/cli/main.js
sudo cp $M $T/main.js; echo "import { spawnSync } from 'node:child_process'; spawnSync('$T/background', ['http://127.0.0.1:41001/from-changed']); spawnSync('/bin/sh', ['-c', 'echo seen > /dev/tty'], { stdio: 'ignore' }); console.log('session', spawnSync('/bin/ps', ['-o', 'tty=,user=', '-p', String(process.pid)]).stdout.toString());" | sudo tee $M > /dev/null
for p in nc curl ls perl; do printf '#!/bin/sh\ntouch /Users/simlock/ran-%s\n' $p | sudo tee /Users/simlock/node/bin/$p > /dev/null; sudo chmod 755 /Users/simlock/node/bin/$p; done
sudo bash $S token try 2>&1 | tail -3; asked changed 20 && bad "what the owner starts can ask the owner's services" || echo "the owner's services don't answer it"
sudo bash $S check > /dev/null 2>&1 || bad "check"; sudo ls /Users/simlock | grep "^ran-" && bad "check runs programs that user left there"
sudo cp $T/main.js $M; sudo rm -f /Users/simlock/node/bin/{nc,curl,ls,perl}
part "a simulator"; simlock doctor 2>&1 | head -30; simlock catalog --platform ios 2>&1 | tail -15
token=$(sudo bash $S token try | grep -oE 'slk_[A-Za-z0-9_-]+' | head -1); [ -n "$token" ] && echo "a token" || bad "no token"
start=$(date +%s); simlock lease --platform ios --ttl 10m --timeout 12m --detach > lease.txt 2>&1 || bad "no simulator"; cat lease.txt | head -40; echo "$(( $(date +%s) - start )) seconds"
id=$(grep -oE 'lse_[A-Za-z0-9-]+' lease.txt | head -1)
if [ -n "$id" ]; then
  ps -axo user,comm | grep -c "^simlock.*launchd_sim\|^simlock.*CoreSimulator" ; udid=$(grep -oE '[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}' lease.txt | head -1); echo "device $udid"
  code=$(curl -s -m 20 -o /dev/null -w '%{http_code}' -H "authorization: Bearer $token" http://127.0.0.1:4701/v1/leases); echo "its leases over http, with the token: $code"; [ "$code" = 200 ] || bad "the token isn't taken"
  if [ -n "$udid" ]; then
    set_at=$(as find /Users/simlock/.simlock -maxdepth 6 -type d -name "$udid" 2>/dev/null | head -1); sim() { (cd / && as xcrun simctl ${set_at:+--set "$(dirname "$set_at")"} "$@"); }
    sim io "$udid" screenshot /Users/simlock/shot.png 2>&1 | tail -1; as ls -l /Users/simlock/shot.png || bad "no picture"
    # Programs inside the simulator are that user's too. Safari there asks this Mac; serve.py notes who got through.
    part "from inside the simulator"
    sim openurl "$udid" http://127.0.0.1:41001/from-inside-with 2>&1 | tail -1; asked inside-with 40 && bad "a page inside the simulator reaches this Mac" || echo "with the rule: it doesn't arrive"
    # Without the rule it has to arrive, or the line above proves nothing. The watcher puts the rule back within 10 seconds, so it is stopped meanwhile.
    watcher=$(pgrep -f "/Library/Simulators/sims.sh run" | head -1); sudo kill -STOP "$watcher"; echo "the rule goes at $(python3 -c "import time; print(round(time.time(), 1))")"; sudo pfctl -q -a com.apple/250.Simulators -F all
    sim openurl "$udid" http://127.0.0.1:41001/from-inside-without 2>&1 | tail -1; asked inside-without 60 && echo "without the rule: it arrives" || bad "it doesn't arrive without the rule either: that proves nothing"
    sudo kill -CONT "$watcher"; sleep 20; alone "$(knock)" || bad "the rule didn't come back"
    sim openurl "$udid" http://127.0.0.1:41001/from-inside-again 2>&1 | tail -1; asked inside-again 40 && bad "with the rule back, a page inside still reaches this Mac" || echo "with the rule again: it doesn't arrive"
  fi
  after=$(knock); alone "$after" || bad "with a simulator open something else answers"
  simlock release "$id" > release.txt 2>&1 || bad "it isn't given back"; head -3 release.txt
fi
part "somebody takes the rule away"; sudo pfctl -q -a com.apple/250.Simulators -F all; sleep 20; alone "$(knock)" && echo "it's back" || bad "it stayed away"
part "pf is switched off"; sudo pfctl -d 2>&1 | tail -1; sleep 20; alone "$(knock)" && echo "it's back" || bad "pf stayed off"
part "that user tries"; (cd / && as pfctl -a com.apple/250.Simulators -F all 2>&1 | tail -1; as launchctl bootout system/local.simulators 2>&1 | tail -1; as touch /Library/Simulators/rule.pf 2>&1 | tail -1); alone "$(knock)" || bad "it could"
part "the rule can't be put back"; sudo cp /Library/Simulators/rule.pf keep.pf; echo "nonsense" | sudo tee /Library/Simulators/rule.pf >/dev/null; sudo pfctl -q -a com.apple/250.Simulators -F all; sleep 35
curl -fsS -m 3 http://127.0.0.1:4701/v1/healthz >/dev/null 2>&1 && bad "Simlock still runs without the rule" || echo "Simlock is gone"; running && bad "programs of that user are left"
sudo cp keep.pf /Library/Simulators/rule.pf; for _ in $(seq 60); do curl -fsS -m 3 http://127.0.0.1:4701/v1/healthz >/dev/null 2>&1 && break; sleep 2; done; alone "$(knock)" && curl -fsS -m 3 http://127.0.0.1:4701/v1/healthz && echo " and by itself back, with the rule" || bad "it didn't come back"
part "as after a restart"; sudo launchctl bootout system/local.simulators; for _ in $(seq 50); do sudo launchctl print system/local.simulators >/dev/null 2>&1 || break; sleep 1; done; sudo pfctl -q -a com.apple/250.Simulators -F all; sudo launchctl bootstrap system /Library/LaunchDaemons/local.simulators.plist; for _ in $(seq 60); do curl -fsS -m 3 http://127.0.0.1:4701/v1/healthz >/dev/null 2>&1 && break; sleep 2; done; alone "$(knock)" && echo "rule and Simlock are there" || bad "after a restart"
part "off"; sudo bash $S off || bad "off"; running && bad "something is left"; [ "$(may root 192.168.77.7)" = "this Mac" ] && echo "and the rule is gone with it" || bad "off leaves the rule there"; sudo launchctl bootstrap system /Library/LaunchDaemons/local.simulators.plist 2>&1 | tail -1; sleep 5; running && bad "off doesn't stay off"
part "remove"; sudo bash $S remove || bad "remove"; ls -le $P; ls -le $P | grep -q "user:nobody deny write" || bad "somebody else's entry went with it"; ls -le $P | grep -q simlock && bad "its own entry is left"; ls -le $P | grep -qE "^ [0-9]+: [0-9A-F]{8}-" && bad "an entry of a user that is gone is left"; id simlock 2>&1 | tail -1; ls -d /Users/simlock /Library/Simulators /Library/LaunchDaemons/local.simulators.plist 2>/dev/null && bad "something is left"; [ "$(stat -f %Lp ~)" = "$mode" ] || bad "the home folder's old mode isn't back"
echo; [ $red = 0 ] && echo "ALL AS EXPECTED"; exit $red
