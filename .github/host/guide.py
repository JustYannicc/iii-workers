"""Commands a person types on the pool's host, word for word but for one rule: the list no longer opens the network program's log
service. Only the values in pool.env are this lab's own."""
ENV_NAMES = ('RELEASE', 'INPUTS', 'ENGINE', 'LIMITS', 'TASK', 'KEYS', 'POOL_NAME', 'ORIGIN', 'OPTIONS')
OPTIONS = '--profile supervised-front --console --provisioning'
PORTS = r'''for PORT in 18317 18372 18375 3113; do nc -z -w 3 <pool host> $PORT && echo "$PORT IS OPEN" || echo "$PORT closed"; done
'''
PULL = r'''python3 -IBS managed/installed.py pull
'''
# check-public: allow-next-line the root account of a disposable machine, not a person's home
READER_SETUP = r'''. /root/pool.env
cd "$RELEASE"
python3 -IBS managed/outside_reader.py setup
'''
# check-public: allow-next-line the root account of a disposable machine, not a person's home
READER_SERVICE = r'''. /root/pool.env
cat > /etc/systemd/system/managed-pool-reader.service <<UNIT
[Unit]
Description=Report the managed pool from outside
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
ExecStart=/usr/bin/python3 -IBS $RELEASE/managed/outside_reader.py run
Restart=always
RestartSec=5
KillMode=mixed
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now managed-pool-reader
systemctl is-active managed-pool-reader
'''
# check-public: allow-next-line the root account of a disposable machine, not a person's home
IDS = r'''. /root/pool.env
cd "$RELEASE"
PROJECT=$(python3 -IBSc 'import json; print(json.load(open("/var/lib/managed-pool/control.json"))["project"])')
LIVE_TASK=$TASK$(python3 -IBSc 'import json; n = json.load(open("/var/lib/managed-pool/control.json"))["launchOrdinal"]; print(f".restart-{n}" if n else "")')
ENGINE_ID=$(docker ps --no-trunc -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=engine")
SUPERVISOR_PID=$(pgrep -f 'managed/installed.py (start|upgrade)')
pool_call() { docker exec "$ENGINE_ID" iii --no-update-check call "$@" --engine ws://127.0.0.1:39869 --no-follow; }
writer_report() { python3 -IBS managed/signals.py --writer-health "$TASK/pools-health" | python3 -m json.tool; }
host_report() { python3 -IBS managed/signals.py --operator-state /var/lib/managed-pool/operator | python3 -m json.tool; }
printf 'project %s\ntask    %s\nengine  %s\nsupervisor %s\n' "$PROJECT" "$LIVE_TASK" "$ENGINE_ID" "$SUPERVISOR_PID"
'''
# check-public: allow-next-line the root account of a disposable machine, not a person's home
START = r'''. /root/pool.env
cd "$RELEASE"
install -d -m 700 "$(dirname "$TASK")"
python3 -IBS managed/installed.py start --engine "$ENGINE" --limits "$LIMITS" \
  --inputs "$INPUTS" --task "$TASK" --pool "$POOL_NAME" --origin "$ORIGIN" $OPTIONS --snapshot-only
'''
# check-public: allow-next-line the root account of a disposable machine, not a person's home
CONSOLE = r'''. /root/pool.env
cd "$RELEASE"
python3 -IBS managed/installed.py console
'''
# check-public: allow-next-line the root account of a disposable machine, not a person's home
CRASH_1 = r'''. /root/pool.env
cd "$RELEASE"
flock --nonblock /var/lib/managed-pool/host.lock true && echo "no supervisor"
PROJECT=$(python3 -IBSc 'import json; print(json.load(open("/var/lib/managed-pool/control.json"))["project"])')
pgrep -a '^docker(-compose)?$' || echo "no docker command"
python3 -IBS managed/signals.py --operator-state /var/lib/managed-pool/operator
'''
IPV6 = (
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    "cat > /root/ipv6-check.py <<'PY'\n"
    'import socket\n'
    'try:\n'
    '    socket.create_connection(("2606:4700:4700::1111", 443), 5).close()\n'
    '    print("IPv6 IS OPEN")\n'
    'except OSError as error:\n'
    '    print("IPv6 closed:", error.strerror or error)\n'
    'PY\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'python3 -IBS /root/ipv6-check.py\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'docker exec -i -u 10001 "$ENGINE_ID" python3 -IBS - < /root/ipv6-check.py\n'
)
PROVIDERS = (
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    "cat > /root/providers-check.py <<'PY'\n"
    'import socket\n'
    'for name in ("api.ipify.org", "platform.claude.com", "api.anthropic.com", "auth.openai.com", "chatgpt.com"):\n'
    '    try:\n'
    '        found = socket.getaddrinfo(name, 443, type=socket.SOCK_STREAM)\n'
    '    except OSError:\n'
    '        print(name, "NOT CHECKED, no address found")\n'
    '        continue\n'
    '    answers = []\n'
    '    for family, kind, proto, _, address in found:\n'
    '        try:\n'
    '            with socket.socket(family, kind, proto) as link:\n'
    '                link.settimeout(5)\n'
    '                answers.append(link.connect_ex(address) == 0)\n'
    '        except OSError:\n'
    '            answers.append(False)\n'
    '    print(name, "OPEN" if any(answers) else "closed")\n'
    'PY\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'python3 -IBS /root/providers-check.py\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'docker exec -i -u 10001 "$ENGINE_ID" python3 -IBS - < /root/providers-check.py\n'
)
FIREWALL_SAVE = (
    '(\n'
    'set -eu\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'mkdir -m 700 /root/before-firewall\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'iptables-save > /root/before-firewall/rules\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'ip6tables-save > /root/before-firewall/rules6\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'if [ -e /etc/docker/daemon.json ]; then cp -a /etc/docker/daemon.json /root/before-firewall/; fi\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    "cat > /root/firewall-undo.sh <<'UNDO'\n"
    '#!/bin/bash\n'
    "# Puts the host back as it was before the pool's firewall. Never while a pool runs: it restarts Docker.\n"
    'systemctl stop firewall-undo.timer\n'
    'systemctl disable --now pool-relays.timer\n'
    'rm -f /etc/systemd/system/docker.service.d/pool-firewall.conf /etc/systemd/resolved.conf.d/pool-names.conf /etc/systemd/timesyncd.conf.d/pool-time.conf /etc/docker/daemon.json\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'if [ -e /root/before-firewall/daemon.json ]; then cp -a /root/before-firewall/daemon.json /etc/docker/; fi\n'
    'systemctl daemon-reload\n'
    'systemctl disable --now pool-names.service pool-firewall.service\n'
    'for T in iptables ip6tables; do $T -F OUTPUT; $T -F DOCKER-USER; $T -F POOL-LIST; $T -X POOL-LIST; done\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'iptables-restore < /root/before-firewall/rules\n'
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'ip6tables-restore < /root/before-firewall/rules6\n'
    'systemctl restart systemd-resolved.service docker.service\n'
    'systemctl try-restart systemd-timesyncd.service || true\n'
    'UNDO\n'
    'echo "way back saved"\n'
    ')\n'
)
FIREWALL_WRITE = r'''(
set -eu
umask 022
NAMES="1password.com 1passwordservices.com slack.com api.ipify.org <sign-in address> <registry> <heartbeat address>"
NAME_SERVERS="<your name servers>"
TIME_SERVERS="<your time servers>"
DATABASE="<address of the database>"
OFFICES="<all public addresses of both offices>"
case "$NAMES $NAME_SERVERS $TIME_SERVERS $DATABASE $OFFICES" in *"<"*) echo "Fill in the values first."; exit 1;; esac
for V in "$NAMES" "$NAME_SERVERS" "$TIME_SERVERS" "$DATABASE" "$OFFICES"; do test -n "$V" || { echo "A value is empty."; exit 1; }; done
BRIDGE=$(ip -4 -o address show docker0 | awk '{ split($4, part, "/"); print part[1] }')
test -n "$BRIDGE" || { echo "docker0 has no address. Is Docker running?"; exit 1; }

{
echo "*filter"
echo ":POOL-LIST - [0:0]"
echo ":DOCKER-USER - [0:0]"
echo "-F OUTPUT"
echo "-A POOL-LIST -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
echo "-A POOL-LIST -p tcp --dport 443 -m set --match-set pool-names dst -j ACCEPT"
for A in $DATABASE; do echo "-A POOL-LIST -d $A -p tcp --dport 5432 -j ACCEPT"; done
echo "-A POOL-LIST -d 192.200.0.0/24 -p tcp -m multiport --dports 80,443 -j ACCEPT"
echo "-A POOL-LIST -p tcp -m multiport --dports 80,443 -m set --match-set pool-relays dst -j ACCEPT"
echo "-A POOL-LIST -p udp --dport 3478 -j ACCEPT"
for A in $OFFICES; do echo "-A POOL-LIST -d $A -p udp -j ACCEPT"; done
echo "-A POOL-LIST -j DROP"
echo "-A OUTPUT -o lo -j ACCEPT"
echo "-A OUTPUT -o docker0 -j ACCEPT"
echo "-A OUTPUT -o br-+ -j ACCEPT"
for A in $NAME_SERVERS; do echo "-A OUTPUT -d $A -p udp --dport 53 -j ACCEPT"; echo "-A OUTPUT -d $A -p tcp --dport 53 -j ACCEPT"; done
for A in $TIME_SERVERS; do echo "-A OUTPUT -d $A -p udp --dport 123 -j ACCEPT"; done
echo "-A OUTPUT -p udp --sport 68 --dport 67 -j ACCEPT"
echo "-A OUTPUT -j POOL-LIST"
echo "-A DOCKER-USER -o docker0 -j RETURN"
echo "-A DOCKER-USER -o br-+ -j RETURN"
echo "-A DOCKER-USER -j POOL-LIST"
echo "COMMIT"
} > /etc/pool-firewall.rules

cat > /etc/pool-firewall.rules6 <<'RULES'
*filter
:POOL-LIST - [0:0]
:DOCKER-USER - [0:0]
-F OUTPUT
-A POOL-LIST -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
-A POOL-LIST -p ipv6-icmp -j ACCEPT
-A POOL-LIST -p tcp -j REJECT --reject-with tcp-reset
-A POOL-LIST -j REJECT
-A OUTPUT -o lo -j ACCEPT
-A OUTPUT -j POOL-LIST
-A DOCKER-USER -o docker0 -j RETURN
-A DOCKER-USER -o br-+ -j RETURN
-A DOCKER-USER -j POOL-LIST
COMMIT
RULES

{
echo "no-resolv"
echo "no-hosts"
for A in $NAME_SERVERS; do echo "server=$A"; done
echo "bind-dynamic"
echo "listen-address=127.0.0.1"
echo "listen-address=$BRIDGE"
echo "cache-size=0"
echo "max-ttl=60"
echo "filter-AAAA"
for N in $NAMES; do echo "ipset=/$N/pool-names"; done
echo "ipset=/tailscale.com/pool-relays"
} > /etc/pool-names.conf

cat > /usr/local/sbin/pool-relays <<'RELAYS'
#!/bin/sh
# Asks for Tailscale's relays by name, so that their addresses reach the set. Tailscale itself never asks.
# After a boot it waits up to 90 seconds until names can be looked up.
for try in $(seq 1 45); do getent ahostsv4 derp1-all.tailscale.com > /dev/null && break; sleep 2; done
for n in $(seq 1 60); do getent ahostsv4 "derp$n-all.tailscale.com" > /dev/null; done
exit 0
RELAYS
chmod 755 /usr/local/sbin/pool-relays

cat > /etc/systemd/system/pool-firewall.service <<'UNIT'
[Unit]
Description=Let the pool's host reach only the listed names
DefaultDependencies=no
After=local-fs.target systemd-modules-load.service
Before=network-pre.target docker.service
Wants=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/ipset -exist create pool-names hash:ip timeout 300
ExecStart=/usr/sbin/ipset -exist create pool-relays hash:ip timeout 86400
ExecStart=/usr/sbin/iptables-restore --wait --noflush /etc/pool-firewall.rules
ExecStart=/usr/sbin/ip6tables-restore --wait --noflush /etc/pool-firewall.rules6

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/pool-names.service <<'UNIT'
[Unit]
Description=The name server that fills the pool's address sets
Requires=pool-firewall.service
After=pool-firewall.service network.target
Before=docker.service
StartLimitIntervalSec=0

[Service]
Type=forking
PIDFile=/run/pool-names.pid
ExecStart=/usr/sbin/dnsmasq --conf-file=/etc/pool-names.conf --pid-file=/run/pool-names.pid
Restart=always
RestartSec=1

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/pool-relays.service <<'UNIT'
[Unit]
Description=Look up Tailscale's relays for the pool's firewall
After=pool-names.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/pool-relays
UNIT

cat > /etc/systemd/system/pool-relays.timer <<'UNIT'
[Unit]
Description=Look up Tailscale's relays every two to three minutes

[Timer]
OnBootSec=10
OnUnitActiveSec=2min

[Install]
WantedBy=timers.target
UNIT

mkdir -p /etc/systemd/system/docker.service.d /etc/systemd/resolved.conf.d /etc/systemd/timesyncd.conf.d /etc/docker
cat > /etc/systemd/system/docker.service.d/pool-firewall.conf <<'UNIT'
[Unit]
Requires=pool-firewall.service
Wants=pool-names.service
After=pool-firewall.service pool-names.service
UNIT

cat > /etc/systemd/resolved.conf.d/pool-names.conf <<'RESOLVE'
[Resolve]
DNS=
DNS=127.0.0.1
Domains=~.
RESOLVE

printf '[Time]\nNTP=%s\n' "$TIME_SERVERS" > /etc/systemd/timesyncd.conf.d/pool-time.conf

python3 - "$BRIDGE" <<'PY'
import json, pathlib, sys
path = pathlib.Path("/etc/docker/daemon.json")
settings = json.loads(path.read_text()) if path.exists() else {}
settings["dns"] = [sys.argv[1]]
path.write_text(json.dumps(settings, indent=2) + "\n")
PY
ipset -exist create pool-names hash:ip timeout 300
ipset -exist create pool-relays hash:ip timeout 86400
iptables-restore --test --noflush /etc/pool-firewall.rules
ip6tables-restore --test --noflush /etc/pool-firewall.rules6
dnsmasq --test --conf-file=/etc/pool-names.conf
echo "files written"
)
'''
FIREWALL_ON = (
    # check-public: allow-next-line the root account of a disposable machine, not a person's home
    'systemd-run --collect --unit=firewall-undo --on-active=15min --timer-property=AccuracySec=1s /bin/bash /root/firewall-undo.sh &&\n'
    'systemctl daemon-reload &&\n'
    'systemctl enable pool-firewall.service pool-names.service pool-relays.timer &&\n'
    'systemctl restart systemd-resolved.service docker.service &&\n'
    '{ systemctl try-restart systemd-timesyncd.service || true; } &&\n'
    'systemctl start pool-relays.timer pool-relays.service &&\n'
    'echo "switched on"\n'
)
FIREWALL_CHECK = r'''systemctl is-active pool-firewall.service pool-names.service docker.service
resolvectl dns
resolvectl domain
timedatectl timesync-status
for NAME in api.ipify.org example.com; do curl -4 -s -o /dev/null --max-time 5 "https://$NAME" && echo "$NAME OPEN" || echo "$NAME closed"; done
for NAME in $(sed -n 's|^ipset=/\(.*\)/pool-names$|\1|p' /etc/pool-names.conf); do getent ahostsv4 "$NAME" > /dev/null && echo "$NAME found" || echo "$NAME NOT FOUND"; done
ipset list pool-names | grep -E '^[0-9]'
ipset list pool-relays | grep -cE '^[0-9]'
'''
CRASH_2 = r'''for SERVICE in watch pools gateway ledger access engine proxy
do
  docker ps -q --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$SERVICE" | xargs -r docker stop -t 120
done
docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | xargs -r docker rm
docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | xargs -r docker volume rm
docker network ls -q --filter "label=com.docker.compose.project=$PROJECT" | xargs -r docker network rm
sleep 30
'''
CRASH_3 = r'''docker ps -aq --filter "label=com.docker.compose.project=$PROJECT"
python3 -IBS managed/host_control.py --acknowledge-stopped "$PROJECT"
'''
