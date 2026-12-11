#!/bin/sh
# Start a throwaway iii engine on 127.0.0.1 with the stock workers ours call while starting, in
# the folder $1, and print its address. Needs `iii` on PATH. Logs: $1/engine.log, $1/compose.log.
#   .github/actions/registry-engine/start.sh /tmp/engine
# III_ENGINE_PORT moves the engine off 49134; the stock http worker listens on 49135.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
work=$1
port=${III_ENGINE_PORT:-49134}
url=ws://127.0.0.1:$port
export III_TELEMETRY_ENABLED=false

mkdir -p "$work"
cp "$here/config.yaml" "$here/worker-compose.yaml" "$here/worker-compose.lock" "$work/"
cd "$work"

# Wait up to $1 seconds for the command after it to succeed; on timeout show the logs and fail.
wait_for() {
  limit=$1
  shift
  waited=0
  until "$@" >/dev/null 2>&1; do
    waited=$((waited + 1))
    if [ "$waited" -ge "$limit" ]; then
      echo "timed out waiting for: $*" >&2
      tail -n 50 engine.log compose.log >&2 2>/dev/null || true
      exit 1
    fi
    sleep 1
  done
}

III_ENGINE_PORT=$port nohup iii --no-update-check --config config.yaml >engine.log 2>&1 &
echo $! >engine.pid
wait_for 30 iii call engine::health::check --engine "$url"

# The stock workers join that engine from the lock, without resolving anything again.
nohup iii --no-update-check compose --up --frozen --engine "$url" -f worker-compose.yaml >compose.log 2>&1 &
echo $! >compose.pid
stock_ready() {
  listed=$(iii call engine::functions::list --engine "$url")
  for id in state::get secrets::on-changed http::status cron::on-tick; do
    case $listed in
      *"\"$id\""*) ;;
      *) return 1 ;;
    esac
  done
}
wait_for 180 stock_ready

echo "$url"
