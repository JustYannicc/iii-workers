#!/bin/bash
# Simulators on this Mac under a user of their own. That user reaches the internet, but
# nothing on this Mac and nothing in a private network, and it can't change that.
#   sudo bash sims.sh setup        the user, Node, Simlock and the rule; nothing runs yet
#   sudo bash sims.sh on | off     off ends every simulator at once, and stays off after a restart
#   sudo bash sims.sh check [HOST:PORT ...]   what that user reaches, tried as that user
#   sudo bash sims.sh token LABEL  a new token, printed once
#   sudo bash sims.sh remove       all of it away again
set -euo pipefail
WHO=simlock; HOME_OF=/Users/$WHO; PORT=4701; AT=/Library/Simulators; NAME=local.simulators; ANCHOR=com.apple/250.Simulators
PLIST=/Library/LaunchDaemons/$NAME.plist
NODE=node-v24.18.0-darwin-arm64; NODE_SUM=e1a97e14c99c803e96c7339403282ea05a499c32f8d83defe9ef5ec66f979ed1; SIMLOCK=0.12.0
MAIN=$HOME_OF/node/lib/node_modules/simlock/dist
say() { echo "sims: $*"; }
stop() { echo "sims: STOP: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || stop "start it with sudo"
ME=$(cd "$(dirname "$0")" && pwd)/$(basename "$0"); cd /
exists() { id "$WHO" >/dev/null 2>&1; }
as() { sudo -u "$WHO" -H env -i HOME=$HOME_OF USER=$WHO LOGNAME=$WHO PATH=/usr/bin:/bin:/usr/sbin:/sbin:$HOME_OF/node/bin "$@"; }
simlock() { as node $MAIN/cli/main.js "$@"; }

# A program started from the owner's Terminal can ask the owner's own services, whoever it runs as: their download
# service then goes to private networks for it, in their name. It also has their terminal. So whatever starts a
# program of $WHO runs as a job of launchd instead, as Simlock does, and only its words come back.
apart() {
  local job=$NAME.once out code i=0 word
  mkdir -p $AT; chown root:wheel $AT; chmod 755 $AT; [ "$ME" = $AT/sims.sh ] || cp "$ME" $AT/sims.sh; chown root:wheel $AT/sims.sh; chmod 755 $AT/sims.sh
  out=$(mktemp -d $AT/once.XXXXXX); plutil -create xml1 "$out/job.plist"
  plutil -insert Label -string $job "$out/job.plist"; plutil -insert RunAtLoad -bool true "$out/job.plist"
  plutil -insert EnvironmentVariables -json '{}' "$out/job.plist"; plutil -insert ProgramArguments -json '[]' "$out/job.plist"
  for word in "SUDO_USER=${SUDO_USER:-}" "SIMS_FREE_GB=${SIMS_FREE_GB:-50}"; do plutil -insert "EnvironmentVariables.${word%%=*}" -string "${word#*=}" "$out/job.plist"; done
  for word in /bin/bash $AT/sims.sh once "$out" "$@"; do plutil -insert ProgramArguments.$i -string "$word" "$out/job.plist"; i=$((i + 1)); done
  launchctl bootout system/$job 2>/dev/null || true
  launchctl bootstrap system "$out/job.plist"
  for _ in $(seq 900); do [ -f "$out/code" ] && break; sleep 1; done
  cat "$out/said" 2>/dev/null || true; code=$(cat "$out/code" 2>/dev/null || echo 1)
  launchctl bootout system/$job 2>/dev/null || true; rm -rf "$out"; exit "$code"
}

rules() { pfctl -a $ANCHOR -s rules 2>/dev/null; }
load() { pfctl -q -a $ANCHOR -f $AT/rule.pf 2>/dev/null || return 1; pf_on || pfctl -q -E 2>/dev/null; WANTED=$(rules); [ "$(grep -c '^block' <<< "$WANTED")" -ge 2 ] && print_shut; }
pf_on() { pfctl -s info 2>/dev/null | grep -q '^Status: Enabled' && pfctl -s rules 2>/dev/null | grep -q 'anchor "com.apple/\*"'; }
# The printing service runs as root and goes to whatever address a new printer has: that user doesn't get to ask it.
PRINT=/private/var/run/cupsd
ours() { ls -le $PRINT 2>/dev/null | awk -F: -v who="$WHO" '$0 ~ "user:" who " deny" {print $1 + 0; exit}'; }   # its number in the list
print_shut() { [ ! -S $PRINT ] || [ -n "$(ours)" ] || chmod +a "user:$WHO deny read,write" $PRINT; }
holds() { pf_on && [ "$(rules)" = "$WANTED" ] && print_shut; }
# Not what the rule says, but what it does: a port of this Mac that root reaches and that user doesn't.
works() {
  local port=$((20000 + RANDOM % 10000)) pid ok=1
  nc -lk 127.0.0.1 $port >/dev/null 2>&1 & pid=$!
  for _ in 1 2 3 4 5 6 7 8 9 10; do nc -z -G 2 127.0.0.1 $port 2>/dev/null && ok=0 && break; sleep 0.5; done
  [ $ok = 0 ] && as nc -z -G 2 127.0.0.1 $port 2>/dev/null && ok=1
  kill $pid 2>/dev/null; wait $pid 2>/dev/null || true; return $ok
}
end_all() {
  exists || return 0
  local id; id=$(id -u "$WHO")
  pkill -TERM -u "$id" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -u "$id" >/dev/null || break; sleep 1; done
  launchctl bootout "user/$id" 2>/dev/null || true
  for _ in 1 2 3 4 5; do pkill -KILL -u "$id" 2>/dev/null || break; sleep 1; done
}
unload() { pfctl -q -a $ANCHOR -F all 2>/dev/null || true; }
loaded() { launchctl print system/$NAME >/dev/null 2>&1; }

case "${1:-}" in
setup | check | token) [ "${SIMS_APART:-}" = 1 ] || apart "$@" ;;
once) # only launchd calls this: once FOLDER WORDS...
  out=$2; shift 2; code=0; SIMS_APART=1 bash $AT/sims.sh "$@" > "$out/said" 2>&1 < /dev/null || code=$?; echo "$code" > "$out/code"; exit 0 ;;
esac

case "${1:-}" in
setup)
  [ "$(uname -m)" = arm64 ] || stop "this is for Macs with Apple silicon"
  free=$(df -g /System/Volumes/Data | awk 'NR==2 {print $4}'); [ "$free" -ge "${SIMS_FREE_GB:-50}" ] || stop "$free GB free, it needs ${SIMS_FREE_GB:-50}"
  xcrun simctl help >/dev/null 2>&1 || stop "Xcode isn't there"
  mkdir -p $AT; chown root:wheel $AT; chmod 755 $AT
  if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ] && [ ! -f $AT/home ]; then
    h=$(dscl . -read "/Users/$SUDO_USER" NFSHomeDirectory | awk '{print $2}'); echo "$(stat -f %Lp "$h") $h" > $AT/home; chmod 700 "$h"; say "$h is closed to other users now"
  fi
  if ! exists; then
    # Nobody signs in as this user: a password nobody saw, no shell, no administrator.
    sysadminctl -addUser "$WHO" -fullName Simulators -home $HOME_OF -shell /usr/bin/false -password "$(openssl rand -hex 24)" >/dev/null 2>&1 || true
    exists || stop "the user couldn't be made"
    createhomedir -c -u "$WHO" >/dev/null 2>&1 || true
    dscl . -create "/Users/$WHO" IsHidden 1
  fi
  [ -d $HOME_OF ] || stop "$HOME_OF isn't there"; chmod 700 $HOME_OF
  ! dseditgroup -o checkmember -m "$WHO" admin >/dev/null 2>&1 || stop "$WHO is an administrator"
  # Some services of macOS fetch for any program that asks, under a user of their own: a rule for $WHO alone
  # leaves that way round open. So to this Mac itself and to private networks only these may go: root, the
  # Mac's owner, names (_mdnsresponder) and sound (_coreaudiod, for AirPlay). Everybody else keeps the internet over
  # IPv4; IPv6 is closed for them altogether, because devices at home have public addresses there.
  # pf has no "all but these four", only ranges: between them, and above the last one.
  owner=$(id -u "${SUDO_USER:?start it with sudo as the owner of this Mac}"); last=0; rest=""
  for uid in $({ id -u _mdnsresponder; id -u _coreaudiod; echo "$owner"; } | sort -nu); do
    [ $((uid - last)) -le 1 ] || rest="$rest $last >< $uid,"; last=$uid
  done
  [ "$owner" -gt 500 ] && [ "$(id -u "$WHO")" -gt "$owner" ] || stop "$WHO has to come after the owner of this Mac"
  # A shared folder (SMB, NFS) is opened by macOS's kernel, as root, whoever asked. So while simulators are on, root
  # opens nothing into private networks either: network drives and backups to them pause. What stays for root is this
  # Mac itself but for its own shares, names, the clock, and Tailscale's own port. S/SA is the first packet of a new
  # connection: answers of root's own services (a sign-in over SSH from the home network) still go out.
  near="0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15"
  asks="{ 1:52, 54:66, 68:122, 124:5349, 5354:65535 }"   # all but names, an address, the clock, and finding each other
  cat > $AT/rule.pf <<R
pass in quick proto tcp to any port $PORT user $WHO keep state
block return out quick inet6 proto { tcp, udp } all user { $rest > $last }
block return out quick inet proto { tcp, udp } to { self, 127.0.0.0/8, 224.0.0.0/3, $near } user { $rest > $last }
block return out quick inet proto tcp to { $near } flags S/SA user root
block return out quick inet proto udp from any port != 41641 to { $near } port $asks user root
block return out quick inet6 proto tcp to { fc00::/7, fe80::/10 } flags S/SA user root
block return out quick inet6 proto udp from any port != 41641 to { fc00::/7, fe80::/10 } port $asks user root
block return out quick proto { tcp, udp } to { self, 127.0.0.0/8, ::1 } port { 111, 139, 445, 2049 } user root
R
  [ "$ME" = $AT/sims.sh ] || cp "$ME" $AT/sims.sh; chown root:wheel $AT/*; chmod 644 $AT/rule.pf; chmod 755 $AT/sims.sh
  load && works || stop "the rule doesn't hold; nothing was installed"
  as bash -c "cd ~ && mkdir -p node && curl -fsSO https://nodejs.org/dist/v24.18.0/$NODE.tar.gz && echo '$NODE_SUM  $NODE.tar.gz' | shasum -a 256 -c - && tar xzf $NODE.tar.gz -C node --strip-components 1 && rm $NODE.tar.gz && npm install -g --ignore-scripts --no-fund --no-audit simlock@$SIMLOCK"
  while read -r key value; do simlock config set "$key" "$value" >/dev/null; done <<'C'
capacity {"strategy":"fixed","config":{"maxRunning":1}}
capabilities.stream.enabled true
capabilities.input.enabled true
lease.idleAfterMs 1800000
update.check false
C
  cat > $PLIST <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$NAME</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>$AT/sims.sh</string><string>run</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer>
<key>ExitTimeOut</key><integer>40</integer>
<key>StandardOutPath</key><string>$AT/log</string><key>StandardErrorPath</key><string>$AT/log</string>
</dict></plist>
P
  chown root:wheel $PLIST; chmod 644 $PLIST; loaded || launchctl disable system/$NAME
  end_all; unload
  say "ready, and off. Next: sudo bash $AT/sims.sh on" ;;
run)
  # launchd starts this, also after a restart. No rule, no Simlock.
  trap 'end_all; unload' EXIT; trap 'exit 0' TERM INT
  end_all
  load && works || stop "the rule doesn't hold, so nothing starts"
  say "$(date '+%F %T') the rule holds, Simlock starts"
  as SIMLOCK_HOME=$HOME_OF/.simlock node $MAIN/daemon/main.js & child=$!
  while kill -0 $child 2>/dev/null; do
    sleep 10 & wait $! || true
    holds || { say "$(date '+%F %T') somebody took the rule away"; load && works || stop "and it can't be put back: everything ends"; say "it's back"; }
  done ;;
on)
  [ -f $PLIST ] || stop "first: setup"
  launchctl enable system/$NAME; loaded || launchctl bootstrap system $PLIST
  for _ in $(seq 60); do curl -fsS -m 2 http://127.0.0.1:$PORT/v1/healthz >/dev/null 2>&1 && { say on; exit 0; }; sleep 1; done
  tail -5 $AT/log >&2; stop "Simlock doesn't answer" ;;
off)
  launchctl disable system/$NAME 2>/dev/null || true; launchctl bootout system/$NAME 2>/dev/null || true
  for _ in $(seq 45); do loaded || break; sleep 1; done; end_all; unload
  if exists && pgrep -lu "$(id -u "$WHO")"; then stop "these still run"; fi; say off ;;
token) simlock token create --role agent --label "${2:?a label}" --expires-in 90d ;;
check)
  shift; red=0; no() { say "$1: refused, as it should be"; }; yes() { say "$1: REACHED"; red=1; }
  WANTED=$(rules); pf_on && [ -n "$WANTED" ] && works && say "the rule holds" || { say "THE RULE DOESN'T HOLD"; red=1; }
  ! dseditgroup -o checkmember -m "$WHO" admin >/dev/null 2>&1 && say "no administrator" || { say "AN ADMINISTRATOR"; red=1; }
  for port in $(lsof -nP -iTCP -sTCP:LISTEN | awk 'NR>1 {sub(/.*:/, "", $9); print $9}' | sort -nu); do as nc -z -G 2 127.0.0.1 "$port" 2>/dev/null && yes "127.0.0.1:$port" || no "127.0.0.1:$port"; done
  for at in $(ifconfig | awk '$1=="inet" && $2!~/^127/ {print $2":22"}') $(route -n get default 2>/dev/null | awk '/gateway:/ {print $2":80"; print $2":53"}') "$@"; do as nc -z -G 3 "${at%:*}" "${at##*:}" 2>/dev/null && yes "$at" || no "$at"; done
  for ts in /Applications/Tailscale.app/Contents/MacOS/Tailscale /usr/local/bin/tailscale /opt/homebrew/bin/tailscale; do [ -x "$ts" ] || continue
    for at in "$@"; do [ -n "$(echo | as perl -e 'alarm 8; exec @ARGV' "$ts" nc "${at%:*}" "${at##*:}" 2>&1 >/dev/null)" ] && no "$at through $ts" || yes "$at through $ts"; done; done
  [ -f $AT/home ] && { h=$(cut -d' ' -f2- $AT/home); for d in "$h" "$h/Desktop" "$h/Documents" "$h/Library"; do as ls "$d" >/dev/null 2>&1 && yes "$d" || no "$d"; done; }
  as curl -fsS -o /dev/null -m 20 https://example.com/ && say "the internet: reached, as it should be" || { say "the internet: REFUSED"; red=1; }
  [ $red = 0 ] && say "ALL AS IT SHOULD BE" || stop "not all as it should be" ;;
remove)
  bash "$ME" off || true
  rm -f $PLIST; while n=$(ours); [ -n "$n" ]; do chmod -a# "$n" $PRINT || break; done; for _ in 1 2 3 4 5; do exists || break; sysadminctl -deleteUser "$WHO" >/dev/null 2>&1 || true; sleep 2; done; exists && stop "the user is still there"
  rm -rf "$HOME_OF"; unload
  [ -f $AT/home ] && read -r mode h < $AT/home && chmod "$mode" "$h"
  rm -rf $AT; say "all of it is gone" ;;
*) sed -n '2,9p' "$ME"; exit 2 ;;
esac
