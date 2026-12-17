#!/bin/sh
# Exercise a positive control, the filter, and a real proxy on a Linux host.
set -eu
: "${PROXY:?set PROXY to the static Linux pool-proxy binary}"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
chmod 755 "$out"
for name in isolation-test restrict; do
  "${CC:-cc}" -Wall -Wextra -Werror -static -O2 "$name.c" -o "$out/$name"
done
cp "$PROXY" "$out/pool-proxy"
if [ -n "${PROXY_TEST_BINARY:-}" ]; then
  cp "$PROXY_TEST_BINARY" "$out/executor.test"
fi
chmod 555 "$out/"*
docker run --rm --read-only --user 10001 --cap-drop ALL \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,mode=1777 \
  -v "$out:/proof:ro" -i alpine:3@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc /bin/sh -es <<'CHECK'
/proof/isolation-test control
/proof/restrict /proof/isolation-test
if [ -x /proof/executor.test ]; then
  /proof/restrict /proof/executor.test
fi
export POOL_PROXY_SOCKET=/tmp/proxy.sock POOL_VAULT_SOCKET=/tmp/vault.sock
export POOL_SOCKS_SOCKET=/tmp/socks.sock POOL_PROXY_KEY_FILE=/tmp/key
export POOL_VAULT_KEY_FILE=/tmp/master POOL_ACCOUNTS_FILE=/tmp/accounts
umask 077
for file in /tmp/key /tmp/master; do
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$file"
done
echo '[{"account":"slot-a","provider":"codex","models":[{"model":"m","aliases":[],"restriction":null}],"bucket":"group-a","shared":false,"maxStreams":2}]' >/tmp/accounts
/proof/restrict /proof/pool-proxy &
pid=$!
deadline=$(($(date +%s)+15))
until [ -S /tmp/proxy.sock ]; do
  kill -0 "$pid"
  test "$(date +%s)" -lt "$deadline"
  sleep 0.05
done
/proof/restrict /proof/pool-proxy check
kill -TERM "$pid"
wait "$pid"
test ! -e /tmp/proxy.sock
echo 'Unix socket liveness and SIGTERM passed'
CHECK
