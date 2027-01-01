#!/bin/bash
# As an ordinary user in a unit of its own: run.sh none|both|rules|layers|settings|interface|port
S="--config-net -q -f -t none -u none -T none -U none --no-map-gw --map-host-loopback none --map-guest-addr none -D 9.9.9.9"; O="--config-net -q -f -D 9.9.9.9"; i="bash /opt/try/inside.sh"
dns='printf "\x12\x34\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x07example\x03com\x00\x00\x01\x00\x01" >&3'
ports() { timeout 6 bash -c 'exec 3<>/dev/tcp/9.9.9.9/853' 2>/dev/null && echo "$1-tcp853 yes" || echo "$1-tcp853 no"
  [ "$(timeout 6 bash -c "exec 3<>/dev/udp/9.9.9.9/53 && $dns && dd bs=512 count=1 <&3 2>/dev/null | wc -c" 2>/dev/null)" -gt 12 ] 2>/dev/null && echo "$1-udp53 yes" || echo "$1-udp53 no"
  curl -s -o /dev/null -m 15 https://1.1.1.1/ && echo "$1-tcp443 yes" || echo "$1-tcp443 no"; }
case $1 in
  none) exec /opt/try/pasta $O -- $i bare;; both) exec /opt/try/pasta $S -- $i rules;; rules) exec /opt/try/pasta $O -- $i rules;; settings) exec /opt/try/pasta $S -- $i open;;
  interface) exec /opt/try/pasta $S --outbound-if4 "$(ip -4 route show default | sed -n 's/.* dev \([^ ]*\).*/\1/p' | head -1)" -- $i open;;
  layers) exec /opt/try/pasta $S -- $i rules /opt/try/pasta $S -- $i open;;   # only the outer layer has rules
  port) ports direct; exec /opt/try/pasta $O -- bash /opt/try/run.sh ports;;
  ports) ports pasta;;
esac
