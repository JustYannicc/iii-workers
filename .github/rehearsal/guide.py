"""Commands a person types on the pool's host, word for word. Only the values in pool.env are this lab's own."""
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
READER_SERVICE = r'''cat > /etc/systemd/system/managed-pool-reader.service <<UNIT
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
CRASH_2 = r'''for SERVICE in gateway watch pools ledger access engine proxy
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
