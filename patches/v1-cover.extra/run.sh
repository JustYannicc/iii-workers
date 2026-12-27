# On a runner, in ade/web, on the combined branch: how often a frame is empty while somebody scrolls fast,
# with six rows of reserve as now and with twelve. Says it, and fails for nothing.
H=$(cd "$(dirname "$0")" && pwd); cp $H/zz-cover.spec.ts e2e/stress/
sed "s/testMatch: \[/testMatch: ['zz-cover.spec.ts',/" e2e/stress/playwright.config.ts > e2e/stress/zz-cover.config.ts
T=src/components/chat/transcript-window.ts
grep -q 'WINDOW_OVERSCAN_ROWS = 6$' $T || { echo "the reserve is not 6 any more"; exit 1; }
WHAT="reserve 6" pnpm exec playwright test -c e2e/stress/zz-cover.config.ts zz-cover --output /tmp/c
pnpm exec playwright test -c e2e/stress/playwright.config.ts transcript-window -g "stays covered scrolling both ways" --repeat-each=8 --output /tmp/c
sed -i 's/WINDOW_OVERSCAN_ROWS = 6$/WINDOW_OVERSCAN_ROWS = 12/' $T
WHAT="reserve 12" pnpm exec playwright test -c e2e/stress/zz-cover.config.ts zz-cover --output /tmp/c
pnpm exec playwright test -c e2e/stress/playwright.config.ts transcript-window -g "stays covered|stays bounded|only the rows around" --repeat-each=4 --output /tmp/c
exit 0
