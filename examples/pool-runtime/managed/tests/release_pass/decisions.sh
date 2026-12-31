set -eu
umask 077
scratch=$(mktemp -d "$RUNNER_TEMP/decisions.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
failed=0
for suite in restart restart_files restart_loop restart_stop terminal supervision grace; do
  echo "Checking $suite"
  python3 -IBS -m unittest discover -s examples/pool-runtime -p "test_managed_$suite.py" -v >"$scratch/log" 2>&1 || failed=1
  grep -E '^(test_[a-z0-9_]+ .* \.\.\. (ok|FAIL|ERROR)|Ran [0-9]+ tests? in [0-9.]+s|OK)$' "$scratch/log" || true
  grep -q '^Ran [1-9]' "$scratch/log" && grep -qx 'OK' "$scratch/log" || failed=1
done
exit "$failed"
