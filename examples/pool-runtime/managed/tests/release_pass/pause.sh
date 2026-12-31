set -eu
umask 077
scratch=$(mktemp -d "$RUNNER_TEMP/pause.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
status=0
node workers/gateway/tests/acceptance/pauses/pause.ts 3>"$scratch/result" >"$scratch/worker.log" 2>&1 || status=$?
cat "$scratch/result"
exit "$status"
