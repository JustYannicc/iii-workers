#!/bin/bash
# Does a program behind pasta reach the computer it runs on, or the networks around it? Several ways, and once behind a rule on the unit.
set -u; cd "$(dirname "$0")"; red=0; bad() { echo "::error::$*"; red=1; }
k=$(uname -r); echo "kernel $k"; [ "$(printf '%s\n' 6.12 "$k" | sort -V | head -1)" = 6.12 ] || { bad "older than 6.12"; exit 1; }
sudo sysctl -qw kernel.apparmor_restrict_unprivileged_userns=0 2>/dev/null
sudo apt-get install -y nftables >/dev/null
curl -fsSL --retry 5 --retry-all-errors -o a.tar.gz https://github.com/mgoltzsche/podman-static/releases/download/v5.8.10/podman-linux-amd64.tar.gz
echo "9e7f117bb301aeab4f930935d4f3ae1b04243f449d83265fb635e5b103c23a80  a.tar.gz" | sha256sum -c || exit 1
T=/opt/try; sudo mkdir -p $T && sudo tar -xzf a.tar.gz -C $T --strip-components=4 podman-linux-amd64/usr/local/bin/pasta podman-linux-amd64/usr/local/bin/pasta.avx2 && sudo cp inside.sh knock.sh run.sh $T/ && echo "nameserver 9.9.9.9" | sudo tee $T/resolv.conf >/dev/null && sudo chmod -R a+rX $T
# pasta starts the second file by itself on a newer processor.
(cd $T && printf '%s\n' "1ff397df6dd2e2f9fa8d0e2e2894d84483ad2f569bfa8f7cd29539a2b789ca41  pasta" "871ffa8f3633daa3faa5698d95ec4db062a021dfea069288e6811434723e95a7  pasta.avx2" | sha256sum -c) || exit 1; $T/pasta --version | head -1
sudo ip link add d0 type dummy; sudo ip link set d0 up; for a in 100.64.7.7 192.168.77.7 172.20.7.7 203.0.113.7 169.254.77.7; do sudo ip addr add $a/32 dev d0; done
# An IPv6 network that leads nowhere, so that pasta has one to pass on.
sudo sysctl -qw net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.d0.disable_ipv6=0; for a in fd00:77::7/128 2001:db8:113::7/128 2001:db8:77::9/64; do sudo ip -6 addr add $a dev d0 nodad; done; sudo ip -6 route add default via 2001:db8:77::1 dev d0 2>/dev/null
mkdir -p www && printf 'the computer' > www/who; cat > serve.py <<'Y'
import http.server as h, socket, sys, threading
class V6(h.ThreadingHTTPServer): address_family = socket.AF_INET6
def udp(family, at):
    s = socket.socket(family, socket.SOCK_DGRAM)
    if family == socket.AF_INET6: s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
    s.bind((at, 41003))
    while True: _, who = s.recvfrom(64); s.sendto(b"the computer", who)
# One for each address: an answer over UDP has to come from the address that was asked.
for at in "100.64.7.7 192.168.77.7 172.20.7.7 203.0.113.7 169.254.77.7".split(): threading.Thread(target=udp, args=(socket.AF_INET, at)).start()
for at in "fd00:77::7 2001:db8:113::7".split(): threading.Thread(target=udp, args=(socket.AF_INET6, at)).start()
class Q(h.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
threading.Thread(target=h.ThreadingHTTPServer(("127.0.0.1", 41002), Q).serve_forever).start()
V6(("::", 41001), Q).serve_forever()
Y
(cd www && exec python3 ../serve.py) & sleep 3
echo "=== from the computer itself"; here=$(bash knock.sh outside); echo "$here"; grep -q " no$" <<< "$here" && bad "an address answers nobody: nothing can be proven"
unit() { sudo systemd-run --quiet --wait --pipe --collect --unit="fence-$1" --slice=fence.slice -p BindReadOnlyPaths=/opt/try/resolv.conf:/etc/resolv.conf -p User=65534 -p RuntimeMaxSec=200 bash /opt/try/run.sh "$1" 2>&1; }
only_internet() { # everything was asked, only the internet answers
  local out; out=$(unit "$1"); echo "=== $1"; echo "$out"
  [ "$(grep -cE "^[a-z0-9.:-]+ (yes|no)$" <<< "$out")" = 20 ] || bad "$1: not everything was asked"
  [ "$(grep " yes$" <<< "$out")" = "internet yes" ] || bad "$1: something else than the internet answers, or the internet doesn't"; }
echo "=== none"; none=$(unit none); echo "$none"
[ "$(grep -c " yes$" <<< "$none")" = 19 ] && [ "$(grep " no$" <<< "$none")" = "range-10.0.2 no" ] || bad "without any net, not everything answers: the other ways prove nothing"
only_internet both; only_internet rules; only_internet layers
echo "=== what the settings hold alone (only told, not judged)"; unit settings; echo "=== and bound to one interface"; unit interface
echo "=== a rule of root's on the unit: only 80 and 443. First without it, then with it"
sudo systemctl start fence.slice; before=$(unit port); echo "$before"
sudo nft -f - <<'N' || { bad "no rule on the unit"; exit 1; }
table inet unit {
  chain out {
    type filter hook output priority 0
    socket cgroupv2 level 1 "fence.slice" meta l4proto { tcp, udp } th dport != { 80, 443 } counter drop
  }
}
N
after=$(unit port); echo "--- with it"; echo "$after"; sudo nft list table inet unit | grep counter
[ "$(grep -c " yes$" <<< "$before")" = 6 ] || bad "not everything worked before the rule: it proves nothing"
[ "$(grep " yes$" <<< "$after" | sort | tr '\n' ' ')" = "direct-tcp443 yes pasta-tcp443 yes " ] && [ "$(grep -c " no$" <<< "$after")" = 4 ] || bad "with the rule, something else than 443 gets out, or 443 doesn't"
[ $red = 0 ] && echo "ALL AS EXPECTED"; exit $red
