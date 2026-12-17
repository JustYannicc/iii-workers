#!/bin/sh
set -eu
# Run *inside* restrict. Only the listener directory and the two
# read-only mounts are shared with this process.
until [ -f "$POOL_PROXY_KEY_FILE" ]; do
  sleep 1
done
exec /bin/pool-proxy
