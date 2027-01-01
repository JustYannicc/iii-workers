#!/bin/bash
# Runs in a network made by pasta: inside.sh rules|open|bare [then a second layer]. Sets the rules (or not) and knocks; but for `bare`, it
# gives up every right before that.
PATH=/usr/sbin:/usr/bin:/sbin:/bin; mode=$1; shift
if [ "$mode" = rules ]; then
  nft -f - <<'N' || { echo "NO RULES"; exit 1; }
table inet fence {
  set closed {
    type ipv4_addr
    flags interval
    elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 203.0.113.7, 224.0.0.0/3 }
  }
  chain out {
    type filter hook output priority 0; policy drop
    oifname "lo" drop
    meta nfproto ipv6 drop
    ip daddr @closed drop
    accept
  }
}
N
fi
[ $# -gt 0 ] && exec "$@"
[ "$mode" = bare ] && exec bash /opt/try/knock.sh
exec setpriv --bounding-set=-all --inh-caps=-all --no-new-privs bash /opt/try/knock.sh
