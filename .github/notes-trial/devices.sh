# The two live proofs of the worker's own, on a throwaway vault: devices that sync, and the plugin's core.
set -euo pipefail
vault=$(mktemp -d)
cd workers/markdown-notes
node --import ../../scripts/engine-check.ts --env-file=../../.env src/index.ts > "$RUNNER_TEMP/worker.log" 2>&1 &
worker=$!
trap 'kill $worker || true' EXIT
for _ in $(seq 60); do
  (cd ../.. && pnpm --silent call configuration::set "{\"id\":\"markdown-notes\",\"value\":{\"folder\":\"$vault\"}}") && break
  sleep 1
done
sleep 2
pnpm --silent live:device || { tail -40 "$RUNNER_TEMP/worker.log"; exit 1; }
pnpm --silent live:plugin || { tail -40 "$RUNNER_TEMP/worker.log"; exit 1; }
git -C "$vault" log --format='%an %s' | head -8
