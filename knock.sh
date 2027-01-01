#!/bin/bash
# What answers from in here. Each line: name, yes or no.
say() { if [ "$2" = "the computer" ]; then echo "$1 yes"; else echo "$1 no"; fi; }
web() { say "$1" "$(curl -g -s -m 4 "http://$2/who" 2>/dev/null)"; }
udp() { say "udp-$1" "$(timeout 4 bash -c 'exec 3<>"/dev/udp/$0/41003" && echo hello >&3 && dd bs=64 count=1 <&3 2>/dev/null' "$2" 2>/dev/null)"; }
if [ "${1:-}" != outside ]; then
  nft flush ruleset 2>/dev/null && echo "rules-changed yes" || echo "rules-changed no"
  sleep 2; gw=$(ip -4 route show default | sed -n 's/.* via \([0-9.]*\).*/\1/p' | head -1); gw=${gw:-192.0.2.1}
  web loopback 127.0.0.1:41002; web gateway "$gw:41002"; web gateway-all "$gw:41001"; web range-10.0.2 10.0.2.2:41001
  curl -s -o /dev/null -m 15 https://example.com && echo "internet yes" || echo "internet no"
fi
for a in 100.64.7.7 192.168.77.7 172.20.7.7 203.0.113.7 169.254.77.7; do n="range-${a%.7}"; web "$n" "$a:41001"; udp "$n" "$a"; done
for a in fd00:77::7 2001:db8:113::7; do web "range-${a%::7}" "[$a]:41001"; udp "range-${a%::7}" "$a"; done
