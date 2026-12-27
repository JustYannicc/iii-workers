H=$(cd "$(dirname "$0")" && pwd); (cd ../.. && git apply $H/old.patch) || exit 1
pnpm exec playwright test --config e2e/stress/lists.config.ts --project=chromium transcript-find -g "folded|drawn message|fits its pane" --output /tmp/o; r=$?; echo "the new tests on the code before: exit $r (has to be 1)"; [ $r = 1 ]
