# v1's two fixes: their tests many times, then without the fixes, where the two new ones have to fail.
H=$(cd "$(dirname "$0")" && pwd); bad=0
t() { pnpm exec playwright test -c e2e/stress/playwright.config.ts transcript-window -g "$1" --repeat-each=$2 --timeout 45000 --output /tmp/c 2>&1 | grep -aE "Received: |^ +[0-9]+ (passed|failed)|✘" | cut -c1-160; return ${PIPESTATUS[0]}; }
echo "== with both"; t "burst|approval far above|while the list still scrolls|far landing" 10 || bad=1; t "jumping back|stays covered|stays bounded" 4 || bad=1
(cd ../.. && git apply -R $H/both.patch) || exit 1; echo "== without them"; t "no frame of the glide|while the list still scrolls" 5 && bad=1
exit $bad
