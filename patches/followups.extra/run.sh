# The three new tests many times, and without the fixes, where each has to fail. Safari's engine too, as far as it runs.
H=$(cd "$(dirname "$0")" && pwd); bad=0
t() { pnpm exec playwright test -c e2e/stress/playwright.config.ts transcript-window -g "$1" --repeat-each=$2 --timeout 45000 --output /tmp/c 2>&1 | grep -aE "Received: |^ +[0-9]+ (passed|failed)|✘" | cut -c1-160; return ${PIPESTATUS[0]}; }
NEW="no frame of the glide|no empty frame without motion|while the list still scrolls"
echo "== with the fixes"; t "$NEW|burst|approval far above" 8 || bad=1
sed "s/browserName: 'chromium'/browserName: 'webkit'/" e2e/stress/playwright.config.ts > e2e/stress/zz-wk.config.ts; echo "== in Safari's engine (says, doesn't count)"; pnpm exec playwright test -c e2e/stress/zz-wk.config.ts transcript-window -g "$NEW|burst" --timeout 45000 --output /tmp/w 2>&1 | grep -aE "✘|✓|Received|passed|failed" | cut -c1-150
(cd ../.. && git apply -R $H/all.patch) || exit 1; for n in "no frame of the glide" "no empty frame without motion" "while the list still scrolls"; do echo "== without: $n"; t "$n" 3 && bad=1; done
exit $bad
