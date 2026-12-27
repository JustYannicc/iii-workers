# Pictures of the rows before and after, then the new tests on the first version: those have to fail there.
H=$(cd "$(dirname "$0")" && pwd); cp $H/shots.spec.ts e2e/stress/zz-shots.spec.ts; sed "s/testMatch: \[/testMatch: ['zz-shots.spec.ts',/" e2e/stress/playwright.config.ts > e2e/stress/zz-shots.config.ts
shots() { mkdir -p /tmp/pictures/$1; SHOTS=/tmp/pictures/$1 pnpm exec playwright test -c e2e/stress/zz-shots.config.ts zz-shots --output /tmp/s || bad=1; }
shots after; git stash -q; shots before; git stash pop -q --index
(cd ../.. && git apply $H/old.patch) && pnpm exec playwright test -c e2e/stress/playwright.config.ts --timeout 90000 transcript-window -g "quiet tool rows" --output /tmp/o; echo "the new tests on the first version: exit $? (has to be 1)"; exit ${bad:-0}
