#!/bin/bash
set -u; red=0; bad() { echo "::error::$*"; red=1; }; sw_vers -productVersion
sudo sysadminctl -addUser guest1 -password "$(openssl rand -hex 16)" >/dev/null 2>&1; id guest1 || exit 1
for a in 100.64.7.7 192.168.77.7 10.77.7.7; do sudo ifconfig lo0 alias $a/32; done; sudo ifconfig lo0 inet6 fd7a:115c:a1e0::7 prefixlen 128 alias
T=/opt/try; sudo mkdir -p $T && sudo cp knock.sh serve.py user.pf $T/ && sudo chmod -R a+rX $T
python3 $T/serve.py & sudo -u guest1 -H python3 $T/serve.py own &
# The first answer of Python's server can take a while on a fresh Mac.
up() { [ "$(curl -s -m 3 http://127.0.0.1:41001/)$(curl -s -g -m 3 "http://[::1]:41002/")$(curl -s -m 3 http://127.0.0.1:41711/)" = "this Macthis Macthis Mac" ]; }
for _ in $(seq 60); do up && break; sleep 2; done; up || { bad "the made-up services didn't start"; exit 1; }
knock() { sudo -u guest1 -H bash $T/knock.sh 2>/dev/null; }
echo "=== without the rule"; before=$(knock); echo "$before"
[ "$(grep -c " yes$" <<< "$before")" = 14 ] || bad "without the rule not everything answers: the rest would prove nothing"
# Into a place that macOS's own pf.conf reads already, so that no file of the system is changed.
sudo pfctl -E -a com.apple/250.OneUser -f $T/user.pf 2>&1 | grep -v -i "altq"; sudo pfctl -a com.apple/250.OneUser -s rules 2>/dev/null
echo "=== with it, as that user"; after=$(knock); echo "$after"
[ "$(grep " yes$" <<< "$after")" = "internet yes" ] && [ "$(grep -c " no$" <<< "$after")" = 13 ] || bad "something else than the internet answers"
echo "=== with it, as somebody else"; other=$(bash $T/knock.sh 2>/dev/null); echo "$other"; [ "$(grep -c " yes$" <<< "$other")" = 14 ] || bad "the rule hits others too"
[ "$(curl -s -m 5 http://127.0.0.1:41711/)" = "this Mac" ] && echo "its own service can still be called" || bad "its own service can't be called any more"
echo "=== can that user take it away?"; sudo -u guest1 -H pfctl -a com.apple/250.OneUser -F all 2>&1 | tail -1; again=$(knock); [ "$again" = "$after" ] || bad "it could"
[ $red = 0 ] && echo "ALL AS EXPECTED"; exit $red
